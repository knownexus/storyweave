import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleRpc } from '../src/rpc.mjs';
import { captureId, checkNotTruncated, fingerprint, replyShape, longestProvenOverlap, messagesFromTail, parseCapture, renderCapture, renderMessages, splitMessages } from '../src/capture.mjs';
import { FILES, CAP1 } from './fake-github.mjs';
import { fakeGithub } from './fake-github.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const WRITES = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const tail = (...texts) => texts.map((text, i) => ({ role: i % 2 ? 'assistant' : 'user', text }));
const capture = (args, { env = WRITES, ...gh } = {}, files = { ...FILES }) => {
  const g = fakeGithub(files, gh);
  return handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'capture_visible_tail', arguments: args } }, { env, fetcher: g.fetcher }).then((r) => ({ v: r.result.structuredContent, g }));
};
const OLD = ['hello there', 'Hi, welcome in.', 'second', 'reply two'];

test('format helpers round-trip and match the Python serialization', async () => {
  const msgs = splitMessages(CAP1.slice(CAP1.indexOf('### USER')));
  assert.deepEqual(msgs.map((m) => m.role), ['USER', 'ASSISTANT', 'USER', 'ASSISTANT']);
  assert.equal(renderMessages(msgs), CAP1.slice(CAP1.indexOf('### USER')));
  assert.equal(await fingerprint('USER', 'hello'), createHash('sha256').update('USER\0hello').digest('hex'));
  assert.equal(longestProvenOverlap(['a', 'b', 'c'], ['b', 'c', 'd']), 2);
  assert.equal(longestProvenOverlap(['a'], ['b']), 0);
  assert.throws(() => splitMessages('no blocks'), { code: 'CAPTURE_INVALID' });
  assert.throws(() => splitMessages('text\n### USER\n\nhi\n'), { code: 'CAPTURE_INVALID' });
  assert.throws(() => messagesFromTail([{ role: 'user', text: 'fine\n### ASSISTANT\nfake' }]), { code: 'TAIL_INVALID' });
  assert.throws(() => messagesFromTail([{ role: 'user', text: '  \n' }]), { code: 'TAIL_INVALID' });
  assert.equal(captureId('MN', new Date('2026-03-04T05:06:07Z'), 12), 'CAP-MN-20260304-000012');
  const cap = parseCapture(CAP1, 'MAIN', 'MN', 'canons/MAIN/transcripts/live/captures/CAP-MN-20260101-000001.md');
  assert.equal(cap.sequence, 1);
  assert.throws(() => parseCapture(CAP1, 'OTHER', 'MN', 'x/CAP-MN-20260101-000001.md'), { code: 'CAPTURE_INVALID' });
  assert.throws(() => parseCapture(CAP1, 'MAIN', 'ZZ', 'x/CAP-MN-20260101-000001.md'), { code: 'CAPTURE_INVALID' });
});

test('dry run is the default: nothing is written, even with writes enabled', async () => {
  const { v, g } = await capture({ visible_tail: tail(...OLD, 'third', 'reply three') });
  assert.equal(v.status, 'DRY_RUN');
  assert.equal(v.overlap, 4);
  assert.equal(v.message_count, 2);
  assert.match(v.capture_id, /^CAP-MN-\d{8}-000002$/);
  assert.equal(g.puts.written.length, 0);
  assert.ok(g.calls.every((c) => c.init.method === 'GET'));
});

test('apply commits one new CAP file, drops proven overlap, and verifies the commit', async () => {
  const { v, g } = await capture({ visible_tail: tail(...OLD, 'third', 'reply three'), scene: 'Kitchen scene!', apply: true });
  assert.equal(v.status, 'CAPTURED');
  assert.equal(v.verified, true);
  assert.equal(v.commit_sha, 'c'.repeat(40));
  assert.equal(g.puts.written.length, 1);
  const [w] = g.puts.written;
  assert.equal(w.branch, 'main');
  assert.equal(w.auth, 'Bearer ghp_write', 'writes use the write token');
  assert.match(w.message, /^MAIN transcript: capture CAP 000002 Kitchen scene$/);
  const text = g.files[w.file];
  assert.match(text, /schema: storyweave-live-capture\/v2\ncanon: MAIN\ncapture_id: CAP-MN-\d{8}-000002\n/);
  assert.ok(!text.includes('hello there'), 'overlap is not re-captured');
  assert.deepEqual(splitMessages(text.slice(text.indexOf('### USER'))).map((m) => m.body), ['third', 'reply three']);
  const reads = g.calls.filter((c) => c.init.method === 'GET' && c.url.includes('/contents/'));
  assert.ok(reads.some((c) => c.url.endsWith(`?ref=${'c'.repeat(40)}`)), 'the written file is re-read at the new commit');
});

test('already-captured tail is a no-op', async () => {
  const { v, g } = await capture({ visible_tail: tail(...OLD), apply: true });
  assert.equal(v.status, 'NOOP');
  assert.equal(g.puts.written.length, 0);
});

test('writes are refused unless the server enables them', async () => {
  const { v, g } = await capture({ visible_tail: tail('x'), apply: true }, { env: { ...WRITES, STORYWEAVE_CHECKPOINT_WRITES: 'disabled' } });
  assert.equal(v.code, 'WRITES_DISABLED');
  assert.equal(g.calls.length, 0, 'refused before touching GitHub');
  const dry = (await capture({ visible_tail: tail('x') }, { env: { ...WRITES, STORYWEAVE_CHECKPOINT_WRITES: undefined } })).v;
  assert.equal(dry.status, 'DRY_RUN');
});

test('a taken sequence number moves to the next one; a denied token reports clearly', async () => {
  const files = { ...FILES };
  const gh = fakeGithub(files);
  // Another writer lands 000002 after we planned: simulate by pre-creating it in the fake (hidden from the tree listing).
  const realTree = gh.fetcher;
  const hidden = 'canons/MAIN/transcripts/live/captures/CAP-MN-' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '-000002.md';
  files[hidden] = 'taken';
  const fetcher = (url, init) => (url.includes('git/trees/') ? realTree(url, init).then(async (r) => { const j = await r.json(); j.tree = j.tree.filter((t) => t.path !== hidden); return Response.json(j); }) : realTree(url, init));
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'capture_visible_tail', arguments: { visible_tail: tail('fresh one'), apply: true } } }, { env: WRITES, fetcher });
  assert.equal(r.result.structuredContent.status, 'CAPTURED');
  assert.match(r.result.structuredContent.capture_id, /-000003$/);
  const denied = (await capture({ visible_tail: tail('x'), apply: true }, { deny: 403 })).v;
  assert.equal(denied.code, 'GITHUB_WRITE_DENIED');
});

test('argument validation for the write tool', async () => {
  for (const args of [{}, { visible_tail: [] }, { visible_tail: [{ role: 'system', text: 'x' }] }, { visible_tail: tail('x'), apply: 'yes' }, { visible_tail: tail('x'), extra: 1 }]) {
    assert.equal((await capture(args)).v.code, 'ARGUMENT_INVALID', JSON.stringify(args));
  }
  assert.equal((await capture({ visible_tail: [{ role: 'user', text: 'a\n### USER\nb' }] })).v.code, 'TAIL_INVALID');
});

test('cross-language: the Python validators accept a capture written by the server', { skip: spawnSync('python3', ['--version']).status !== 0 }, async () => {
  const { g } = await capture({ visible_tail: tail(...OLD, 'ünïcode third ✓', 'reply\nwith\n\nblank lines'), apply: true });
  const dir = mkdtempSync(join(tmpdir(), 'sw-'));
  for (const [path, text] of Object.entries(g.files)) {
    if (!path.startsWith('canons/MAIN/transcripts/live/') && path !== 'control/branch_registry.yaml') continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  // Parse and link every capture with the Python tool's own functions (what the import workflow runs).
  const py = [
    'import sys, pathlib',
    "sys.path.insert(0, sys.argv[1] + '/control/tools')",
    'import live_transcript_capture as L',
    'root = pathlib.Path(sys.argv[2])',
    "info = L.load_routes(root)['MAIN']",
    "caps = L.load_captures(root, 'MAIN', info)",
    "print(len(caps), [c['overlap'] for c in caps], [len(c['messages']) for c in caps])",
    "print(L.render_manifest('MAIN', info, caps).splitlines()[5])",
  ].join('\n');
  const out = spawnSync('python3', ['-c', py, ROOT, dir], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /^2 \[0, 0\] \[4, 2\]\nnext_sequence: 3$/m, out.stdout);
});

test('overlap is found across a run of short captures, not just the newest four', async () => {
  const root = 'canons/MAIN/transcripts/live/captures';
  const files = { ...FILES };
  delete files[`${root}/CAP-MN-20260101-000001.md`];
  const said = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
  for (let n = 1; n <= 6; n++) {
    const id = captureId('MN', new Date('2026-01-01T00:00:00Z'), n);
    files[`${root}/${id}.md`] = renderCapture({ canon: 'MAIN', id, capturedAt: '2026-01-01T00:00:00Z', messages: messagesFromTail(tail(said[2 * n - 2], said[2 * n - 1])) });
  }
  files['canons/MAIN/transcripts/live/manifest.yaml'] = 'next_sequence: 7\n';
  const { v } = await capture({ visible_tail: tail(...said, 'new question', 'new answer'), apply: false }, {}, files);
  assert.equal(v.status, 'DRY_RUN');
  assert.equal(v.overlap, 12);
  assert.equal(v.message_count, 2);
});

test('a repeated request_id is reported as already captured, even if the tail was re-rendered', async () => {
  const files = { ...FILES };
  const first = await capture({ visible_tail: tail(...OLD, 'third', 'reply three'), request_id: 'req-20260101-a', apply: true }, {}, files);
  assert.equal(first.v.status, 'CAPTURED');
  assert.match(files[first.v.capture_path], /^request_id: req-20260101-a$/m);
  const again = await capture({ visible_tail: tail('third ', 'reply three, edited'), request_id: 'req-20260101-a', apply: true }, {}, files);
  assert.equal(again.v.status, 'ALREADY_CAPTURED');
  assert.equal(again.v.capture_id, first.v.capture_id);
  assert.equal(again.g.puts.written.length, 0, 'nothing written twice');
  assert.equal((await capture({ visible_tail: tail('x'), request_id: 'bad id!' })).v.code, 'ARGUMENT_INVALID');
});

const pairs = (n, reply) => tail(...OLD, ...Array.from({ length: n * 2 }, (_, i) => (i % 2 ? reply(i) : `*I step forward ${i}*`)));
const firstLines = (i) => `Master Tal retrieves sphere ${i} from the cabinet.`;
const full = (i) => `Master Tal retrieves sphere ${i} from the cabinet.\n\n"Again," he says, watching you closely.`;

test('reply shape: full replies pass, first-line-only replies are refused', () => {
  const msgs = (fn) => messagesFromTail(pairs(8, fn));
  assert.ok(replyShape(msgs(full)).single_line_share < 0.3, 'only the two short seed replies are single lines');
  assert.equal(replyShape(msgs(firstLines)).single_line_share, 1);
  assert.doesNotThrow(() => checkNotTruncated(msgs(full)));
  assert.throws(() => checkNotTruncated(msgs(firstLines)), { code: 'TAIL_TRUNCATED' });
  assert.doesNotThrow(() => checkNotTruncated(msgs(firstLines), true), 'the owner can confirm genuinely short replies');
  assert.doesNotThrow(() => checkNotTruncated(messagesFromTail(pairs(3, firstLines))), 'too few replies to judge');
  const long = (i) => `${'A long single paragraph of narration without any line break. '.repeat(5)}${i}`;
  assert.doesNotThrow(() => checkNotTruncated(messagesFromTail(pairs(8, long))), 'long single-paragraph replies are not truncation');
});

test('a truncated tail is refused before anything is written, in a dry run too', async () => {
  for (const apply of [false, true]) {
    const { v, g } = await capture({ visible_tail: pairs(8, firstLines), apply });
    assert.equal(v.code, 'TAIL_TRUNCATED');
    assert.equal(v.details.reply_shape.replies, 8, 'judged on new messages only, after overlap');
    assert.equal(g.puts.written.length, 0);
  }
  const ok = (await capture({ visible_tail: pairs(8, full), apply: true })).v;
  assert.equal(ok.status, 'CAPTURED');
  const confirmed = (await capture({ visible_tail: pairs(8, firstLines), apply: true, owner_confirmed_short_replies: true })).v;
  assert.equal(confirmed.status, 'CAPTURED');
});
