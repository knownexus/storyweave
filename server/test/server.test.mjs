import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { handleMcp, handleStatus } from '../src/http.mjs';
import { parseRegistry, resolveCanon } from '../src/registry.mjs';
import { parseState, pendingEntries } from '../src/scene.mjs';
import { tokens, windows, authorityOf } from '../src/search.mjs';
import { Snapshot } from '../src/snapshot.mjs';
import { FILES, REGISTRY, SHA_A, SHA_B, fakeGithub } from './fake-github.mjs';

const env = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_test' };
const call = (name, args, opts = {}, files = FILES, ghOpts) => {
  const gh = fakeGithub(files, ghOpts);
  return handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { env: opts.env ?? env, fetcher: gh.fetcher }).then((r) => ({ r, gh }));
};

test('registry: primary, prefix with trailing comment, frozen primary refused by default', () => {
  const reg = parseRegistry(REGISTRY);
  assert.equal(reg.primary, 'MAIN');
  assert.equal(reg.branches.MAIN.prefix, 'MN');
  assert.equal(resolveCanon(reg, 'main').id, 'MAIN');
  assert.equal(resolveCanon(reg, 'old').status, 'legacy_frozen');
  assert.throws(() => resolveCanon(reg, 'nope'), { code: 'CANON_UNKNOWN' });
  assert.throws(() => resolveCanon({ ...reg, primary: 'OLD' }), { code: 'CANON_FROZEN' });
  assert.throws(() => parseRegistry('primary: A\nbranches:\n  A:\n    path: ../escape\n'), { code: 'REGISTRY_INVALID' });
  assert.throws(() => parseRegistry('primary: B\nbranches:\n  A:\n    path: canons/A\n'), { code: 'REGISTRY_INVALID' });
});

test('state parsing matches the lines scene_registry.py reads', () => {
  const s = parseState(FILES['canons/MAIN/00_CURRENT_STATE.md']);
  assert.deepEqual(s, { checkpoint: 'MN-CP-20260101-001', last_sync: 'MN-SYNC-20260101-001', saved_endpoint: 'TX-MN-20260101-001#0007', time: 'Year 3, Day 4, 09:30', location: 'Lighthouse Kitchen', present: 'Ada Vale and Bram' });
  assert.deepEqual(pendingEntries(FILES['canons/MAIN/11_LIVE_SESSION_LEDGER.md']), [{ heading: 'MN-CP-20260101-001 — kitchen', status: 'PENDING' }]);
});

test('get_scene_context pins one sha and reports provenance without file bodies', async () => {
  const { r, gh } = await call('get_scene_context', {});
  assert.equal(r.result.isError, false);
  const v = r.result.structuredContent;
  assert.equal(v.status, 'OK');
  assert.equal(v.canon, 'MAIN');
  assert.equal(v.grounding_sha, SHA_A);
  assert.equal(v.scene.saved_endpoint, 'TX-MN-20260101-001#0007');
  assert.equal(v.scene_ids.location_id, 'LOC-kitchen');
  assert.equal(v.pending_ledger_entries.length, 1);
  assert.ok(v.provenance.every((p) => p.grounding_sha === SHA_A && /^[a-f0-9]{64}$/.test(p.sha256) && !('text' in p)));
  assert.ok(v.on_demand.includes('canons/MAIN/07a_Communication_and_Knowledge_Invariants.md'));
  const reads = gh.calls.filter((c) => c.url.includes('/contents/'));
  assert.ok(reads.every((c) => c.url.endsWith(`?ref=${SHA_A}`)), 'every content read uses the pinned sha');
  assert.ok(gh.calls.every((c) => c.init.method === 'GET'), 'read-only');
});

test('explicit canon is case-insensitive and unknown canons fail with the registered list', async () => {
  assert.equal((await call('get_scene_context', { canon: 'main' })).r.result.structuredContent.canon, 'MAIN');
  const { r } = await call('get_scene_context', { canon: 'ZZZ' });
  assert.equal(r.result.isError, true);
  assert.equal(r.result.structuredContent.code, 'CANON_UNKNOWN');
  assert.deepEqual(r.result.structuredContent.details.registered.sort(), ['MAIN', 'OLD']);
});

test('pinned_sha: older ancestor is accepted, a non-ancestor is refused', async () => {
  const ok = await call('get_scene_context', { pinned_sha: SHA_B }, {}, FILES, { head: SHA_A, compare: 'ahead' });
  assert.equal(ok.r.result.structuredContent.grounding_sha, SHA_B);
  const bad = await call('get_scene_context', { pinned_sha: SHA_B }, {}, FILES, { head: SHA_A, compare: 'diverged' });
  assert.equal(bad.r.result.structuredContent.code, 'SHA_NOT_ON_BRANCH');
  const short = await call('get_scene_context', { pinned_sha: 'abc' });
  assert.equal(short.r.result.structuredContent.code, 'ARGUMENT_INVALID');
});

test('continuity_lookup returns cited windows, skips transcripts, and says a miss is not proof', async () => {
  const { r } = await call('continuity_lookup', { query: 'Ada mends lamps with brass wire' });
  const v = r.result.structuredContent;
  assert.equal(v.status, 'OK');
  assert.equal(v.results[0].path, 'canons/MAIN/01_Character_Bible.md');
  assert.equal(v.results[0].authority, 'character_bible');
  assert.match(v.results[0].text, /brass wire/);
  assert.ok(v.results.every((x) => !x.path.includes('/transcripts/')), 'transcripts are not searched');
  const miss = (await call('continuity_lookup', { query: 'dragons in the cellar' })).r.result.structuredContent;
  assert.equal(miss.status, 'NO_MATCH');
  assert.match(miss.note, /does not prove/);
  const vague = (await call('continuity_lookup', { query: 'the and' })).r.result.structuredContent;
  assert.equal(vague.code, 'QUERY_TOO_VAGUE');
});

test('search helpers', () => {
  assert.deepEqual(tokens('The Keeper mends the lamp'), ['keeper', 'mends', 'lamp']);
  assert.equal(authorityOf('canons/MAIN/04_Timeline.md'), 'timeline');
  assert.equal(authorityOf('canons/MAIN/character_sheets/Ada.md'), 'character_sheet');
  const text = Array.from({ length: 40 }, (_, i) => (i === 5 || i === 30 ? 'lamp keeper brass' : 'filler')).join('\n');
  const w = windows(text, ['lamp', 'keeper', 'brass'], 5);
  assert.equal(w.length, 2);
  assert.equal(windows(text, ['lamp', 'keeper', 'brass'], 1).length, 1);
});

test('arguments are validated and unknown tools rejected', async () => {
  assert.equal((await call('continuity_lookup', {})).r.result.structuredContent.code, 'ARGUMENT_INVALID');
  assert.equal((await call('get_scene_context', { bogus: 1 })).r.result.structuredContent.code, 'ARGUMENT_INVALID');
  assert.equal((await call('continuity_lookup', { query: 'x'.repeat(501) })).r.result.structuredContent.code, 'ARGUMENT_INVALID');
  const { r } = await call('nope', {});
  assert.equal(r.error.code, -32602);
});

test('configuration errors never reach GitHub and never echo the token', async () => {
  const { r, gh } = await call('get_scene_context', {}, { env: { GITHUB_TOKEN: 'ghp_secret' } });
  assert.equal(r.result.structuredContent.code, 'CONFIG_REPO');
  assert.equal(gh.calls.length, 0);
  const noToken = (await call('get_scene_context', {}, { env: { STORYWEAVE_REPO: 'o/n' } })).r.result.structuredContent;
  assert.equal(noToken.code, 'GITHUB_NOT_CONFIGURED');
  assert.ok(!JSON.stringify(noToken).includes('ghp_'));
});

test('GitHub failures map to stable codes and no canon is substituted', async () => {
  const gh = (status) => async () => new Response('{}', { status });
  for (const [status, code] of [[401, 'GITHUB_AUTH_FAILED'], [403, 'GITHUB_ACCESS_OR_RATE_LIMIT'], [500, 'GITHUB_UNAVAILABLE']]) {
    const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_scene_context', arguments: {} } }, { env, fetcher: gh(status) });
    assert.equal(r.result.structuredContent.code, code);
  }
});

test('unsafe paths and the request budget are enforced', async () => {
  const s = await Snapshot.open({ repo: 'o/n', branch: 'main', token: 't' }, fakeGithub(FILES).fetcher);
  for (const bad of ['../x', '/etc/passwd', 'a//b', 'a/./b', 'a\\b']) await assert.rejects(s.read(bad), { code: 'PATH_INVALID' });
  s.requests = 85;
  await assert.rejects(s.api('commits/main'), { code: 'RETRIEVAL_BUDGET' });
});

test('protocol methods: initialize, ping, tools/list, notifications, unknown', async () => {
  const rpc = (m, params, id = 1) => handleRpc({ jsonrpc: '2.0', id, method: m, params }, { env });
  assert.equal((await rpc('initialize', { protocolVersion: '2025-03-26' })).result.protocolVersion, '2025-03-26');
  assert.equal((await rpc('initialize', { protocolVersion: '1999' })).result.protocolVersion, '2025-06-18');
  assert.deepEqual((await rpc('ping')).result, {});
  const list = (await rpc('tools/list')).result.tools;
  assert.deepEqual(list.map((t) => t.name), ['get_scene_context', 'continuity_lookup', 'capture_visible_tail', 'prepare_checkpoint', 'save_checkpoint', 'get_knowledge_context', 'validate_draft', 'advance_transcript', 'list_plot_points', 'update_plot_points', 'save_chapter']);
  assert.ok(list.every((t) => !('run' in t)));
  assert.deepEqual(list.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), ['capture_visible_tail', 'save_checkpoint', 'advance_transcript', 'update_plot_points', 'save_chapter']);
  assert.equal(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, { env }), null);
  assert.equal((await rpc('nope')).error.code, -32601);
  assert.equal((await handleRpc({ method: 'x' }, { env })).error.code, -32600);
});

test('HTTP: POST /mcp, origin check, bad JSON, notifications, and /status', async () => {
  const { fetcher } = fakeGithub(FILES);
  const post = (body, headers = {}) => handleMcp(new Request('https://s.example/mcp', { method: 'POST', body, headers }), env, fetcher);
  const ok = await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_scene_context', arguments: {} } }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'private, no-store');
  assert.equal((await ok.json()).result.structuredContent.canon, 'MAIN');
  assert.equal((await post('{nope')).status, 400);
  assert.equal((await post('{}', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status, 202);
  assert.equal((await handleMcp(new Request('https://s.example/mcp'), env, fetcher)).status, 405);
  const status = await (await handleStatus(new Request('https://s.example/status'), env, fetcher)).json();
  assert.deepEqual([status.github, status.primary, status.canons, status.pinned_sha], ['connected', 'MAIN', ['OLD', 'MAIN'], SHA_A]);
  assert.ok(!JSON.stringify(status).includes('Lighthouse'), 'status never returns canon text');
  const down = await (await handleStatus(new Request('https://s.example/status'), {}, fetcher)).json();
  assert.equal(down.github, 'unavailable');
});
