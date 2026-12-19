import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash } from 'node:crypto';
import { limiter, rateLimitWait, request, setSleep } from '../src/github.mjs';
import { loadConfig } from '../src/config.mjs';
import { commitFiles } from '../src/commit.mjs';
import { createFile } from '../src/capture.mjs';
import { errorResult, handleRpc } from '../src/rpc.mjs';
import { Snapshot } from '../src/snapshot.mjs';
import { StoryError } from '../src/errors.mjs';
import { FILES, SHA_A, fakeGithub } from './fake-github.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const config = loadConfig(ENV);
const waits = [];
let restore;
before(() => { restore = setSleep(async (ms) => { waits.push(ms); }); });
after(() => setSleep(restore));

const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers });
/** A fetcher that answers from a list, one entry per call; a function entry is called, an Error is thrown. */
const script = (...answers) => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(url, init) : next.clone();
  };
  return { fetcher, calls };
};
const timeout = () => Object.assign(new Error('timed out'), { name: 'TimeoutError' });

test('a 503 is retried and the later success returned', async () => {
  const s = script(json({}, 503), json({}, 502), json({ ok: 1 }));
  const r = await request(config, s.fetcher, 'commits/main');
  assert.equal(r.status, 200);
  assert.equal(s.calls.length, 3);
});

test('a persistent 5xx is returned after three tries for the caller to map', async () => {
  const s = script(json({}, 500));
  assert.equal((await request(config, s.fetcher, 'x')).status, 500);
  assert.equal(s.calls.length, 3);
});

test('429 with a short Retry-After waits; a long one fails fast with retry_after_s', async () => {
  waits.length = 0;
  const short = script(json({}, 429, { 'retry-after': '2' }), json({ ok: 1 }));
  assert.equal((await request(config, short.fetcher, 'x')).status, 200);
  assert.ok(waits.includes(2000));
  const long = script(json({}, 429, { 'retry-after': '30' }));
  await assert.rejects(request(config, long.fetcher, 'x'), (e) => e.code === 'GITHUB_RATE_LIMITED' && e.retryable === true && e.retry_after_s === 30);
  assert.equal(long.calls.length, 1, 'no point waiting past the cap');
});

test('a plain 403 is not a rate limit and is not retried', async () => {
  const s = script(json({}, 403));
  assert.equal((await request(config, s.fetcher, 'x')).status, 403);
  assert.equal(s.calls.length, 1);
  assert.equal(rateLimitWait(json({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1010' }), 1_000_000), 10);
});

test('network failures and timeouts become retryable codes after three tries', async () => {
  const net = script(new TypeError('fetch failed'));
  await assert.rejects(request(config, net.fetcher, 'x'), (e) => e.code === 'GITHUB_UNAVAILABLE' && e.retryable);
  assert.equal(net.calls.length, 3);
  await assert.rejects(request(config, script(timeout()).fetcher, 'x'), (e) => e.code === 'GITHUB_TIMEOUT' && e.retryable);
  const recovered = script(timeout(), json({ ok: 1 }));
  assert.equal((await request(config, recovered.fetcher, 'x')).status, 200);
});

test('writes are sent once unless they are safe to repeat', async () => {
  const s = script(json({}, 503));
  assert.equal((await request(config, s.fetcher, 'git/refs/heads/main', { method: 'PATCH', body: {}, retry: false })).status, 503);
  assert.equal(s.calls.length, 1);
  assert.match(s.calls[0].init.headers.Authorization, /ghp_read/);
});

test('the limiter keeps at most four requests in flight', async () => {
  const run = limiter(4);
  let active = 0, peak = 0;
  await Promise.all(Array.from({ length: 12 }, () => run(async () => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 2));
    active--;
  })));
  assert.equal(peak, 4);
});

test('files over 1 MB are read through the blob API', async () => {
  const text = '# Timeline\n' + 'Day 1. '.repeat(10);
  const sha = createHash('sha1').update('blob x').digest('hex');
  const fetcher = async (url) => {
    if (url.endsWith('/commits/main')) return json({ sha: SHA_A });
    if (url.includes('/contents/')) return json({ type: 'file', encoding: 'none', content: '', sha, size: 2_000_000 });
    if (url.endsWith(`/git/blobs/${sha}`)) return json({ encoding: 'base64', content: Buffer.from(text).toString('base64') });
    return json({}, 404);
  };
  const s = await Snapshot.open(config, fetcher);
  const got = await s.read('canons/MAIN/04_Timeline.md');
  assert.equal(got.text, text);
  assert.equal(got.git_blob_sha, sha);
});

test('reads at one commit are cached across snapshots and de-duplicated within one', async () => {
  const g = fakeGithub({ ...FILES });
  const a = await Snapshot.open(config, g.fetcher);
  await Promise.all([a.read('canons/MAIN/07_Rules_and_System_Mechanics.md'), a.read('canons/MAIN/07_Rules_and_System_Mechanics.md')]);
  const b = await Snapshot.open(config, g.fetcher);
  await b.read('canons/MAIN/07_Rules_and_System_Mechanics.md');
  assert.equal(g.calls.filter((c) => c.url.includes('/contents/canons/MAIN/07_')).length, 1);
  const other = await Snapshot.open(loadConfig({ ...ENV, GITHUB_TOKEN: 'ghp_other' }), g.fetcher);
  await other.read('canons/MAIN/07_Rules_and_System_Mechanics.md');
  assert.equal(g.calls.filter((c) => c.url.includes('/contents/canons/MAIN/07_')).length, 2, 'another credential never reads the cache');
});

const files = [{ path: 'canons/MAIN/a.md', text: 'alpha\n' }];
const losePatch = (g, { land }) => {
  let lost = false;
  return async (url, init = {}) => {
    if (init.method === 'PATCH' && !lost) {
      lost = true;
      if (land) await g.fetcher(url, init); // GitHub applied it, but the answer never arrived
      throw new TypeError('connection reset');
    }
    return g.fetcher(url, init);
  };
};

test('a lost branch-update answer is resolved by re-reading the branch', async () => {
  const landed = fakeGithub({ ...FILES });
  const r1 = await commitFiles(config, losePatch(landed, { land: true }), new Snapshot(config, landed.fetcher, SHA_A), files, 'm\n');
  assert.equal(landed.git.refUpdates.length, 1, 'not sent twice');
  assert.equal(r1.commit_sha, landed.head);

  const missed = fakeGithub({ ...FILES });
  const r2 = await commitFiles(config, losePatch(missed, { land: false }), new Snapshot(config, missed.fetcher, SHA_A), files, 'm\n');
  assert.equal(missed.git.refUpdates.length, 1, 'sent again once, then landed');
  assert.equal(r2.commit_sha, missed.head);

  const moved = fakeGithub({ ...FILES });
  const movedFetch = async (url, init = {}) => {
    if (init.method === 'PATCH') { moved.advance(); throw new TypeError('reset'); }
    return moved.fetcher(url, init);
  };
  await assert.rejects(commitFiles(config, movedFetch, new Snapshot(config, moved.fetcher, SHA_A), files, 'm\n'), { code: 'COMMIT_CONFLICT' });
});

test('a lost capture answer is resolved by re-reading the file', async () => {
  const g = fakeGithub({ ...FILES });
  let lost = false;
  const fetcher = async (url, init = {}) => {
    if (init.method === 'PUT' && !lost) { lost = true; await g.fetcher(url, init); throw new TypeError('reset'); }
    return g.fetcher(url, init);
  };
  const made = await createFile(config, fetcher, 'canons/MAIN/new.md', 'exact bytes\n', 'msg');
  assert.equal(made.exists, false);
  assert.equal(made.commit_sha, 'c'.repeat(40));
  assert.equal(g.puts.written.length, 1, 'not written twice');

  const g2 = fakeGithub({ ...FILES });
  let lost2 = false;
  const fetcher2 = async (url, init = {}) => {
    if (init.method === 'PUT' && !lost2) { lost2 = true; throw new TypeError('reset'); }
    return g2.fetcher(url, init);
  };
  assert.equal((await createFile(config, fetcher2, 'canons/MAIN/new.md', 'exact bytes\n', 'msg')).exists, false);
  assert.equal(g2.puts.written.length, 1, 'sent again once after confirming it was absent');

  const g3 = fakeGithub({ ...FILES, 'canons/MAIN/new.md': 'someone else\n' });
  const fetcher3 = async (url, init = {}) => {
    if (init.method === 'PUT') throw new TypeError('reset');
    return g3.fetcher(url, init);
  };
  assert.equal((await createFile(config, fetcher3, 'canons/MAIN/new.md', 'exact bytes\n', 'msg')).exists, true);
});

test('tool errors say whether a retry may help and carry a request id; internal errors leak nothing', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const e = errorResult('get_scene_context', new StoryError('GITHUB_RATE_LIMITED', 'wait', undefined, { retryable: true, retry_after_s: 30 }));
    assert.equal(e.retryable, true);
    assert.equal(e.retry_after_s, 30);
    assert.match(e.request_id, /^[0-9a-f]{8}$/);
    const i = errorResult('x', new TypeError('secret canon text'));
    assert.equal(i.code, 'INTERNAL');
    assert.ok(!JSON.stringify(i).includes('secret'));
    const down = async () => new Response('{}', { status: 503 });
    const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_scene_context', arguments: {} } }, { env: ENV, fetcher: down });
    assert.equal(r.result.structuredContent.code, 'GITHUB_UNAVAILABLE');
    assert.equal(r.result.structuredContent.retryable, true);
  } finally {
    console.error = quiet;
  }
});
