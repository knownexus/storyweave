import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { openEntries, parseLedger } from '../src/sync.mjs';
import { FILES, LEDGER, STATE, fakeGithub } from './fake-github.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const P = 'canons/MAIN/';
const call = async (g, name, args, env = ENV) => {
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { env, fetcher: g.fetcher });
  return r.result.structuredContent;
};
// Two open checkpoints: 001 (no targets) then 002 (targets the relationship map), plus a merged sync.
const LEDGER2 = LEDGER.replace('## MN-SYNC-20260101-001', `## MN-CP-20260102-002 — dinner
**Status:** PENDING

- Bram stayed the night.

**Targets:** canons/MAIN/03_Relationship_Map.md
**Source:** CAP-MN-20260101-000001

## MN-SYNC-20260101-001`);
const STATE2 = STATE.replace('**Last complete safe-canon sync:**', '**Latest sync attempt:** `MN-SYNC-20260101-001`\n**Last complete safe-canon sync:**');
const files = () => ({
  ...FILES,
  [`${P}11_LIVE_SESSION_LEDGER.md`]: LEDGER2,
  [`${P}00_CURRENT_STATE.md`]: STATE2,
  [`${P}03_Relationship_Map.md`]: '# Relationships\n\n## Ada and Bram\n\nStrangers.\n',
});
const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const SYNC = `MN-SYNC-${today}-002`;
const both = (over = {}) => ({
  title: 'Kitchen evening',
  entries: [{ id: 'MN-CP-20260101-001', status: 'MERGED' }, { id: 'MN-CP-20260102-002', status: 'MERGED' }],
  edits: [
    { path: '03_Relationship_Map.md', find: 'Strangers.', replace: 'Friendly; Bram stayed the night (MN-CP-20260102-002).', entries: ['MN-CP-20260102-002'] },
    { path: 'canons/MAIN/01_Character_Bible.md', find: 'mends lamps with brass wire.', replace: 'mends lamps with brass wire and repaired the great lamp.', entries: ['MN-CP-20260101-001'] },
  ],
  ...over,
});

test('ledger parsing: open entries in order, labels, targets and dates', () => {
  const all = parseLedger(LEDGER2);
  assert.deepEqual(all.map((e) => [e.id, e.label]), [['MN-CP-20260101-001', 'PENDING'], ['MN-CP-20260102-002', 'PENDING'], ['MN-SYNC-20260101-001', 'MERGED']]);
  assert.deepEqual(all[1].targets, ['canons/MAIN/03_Relationship_Map.md']);
  assert.equal(all[1].date, '2026-01-02');
  assert.deepEqual(openEntries(all).map((e) => e.id), ['MN-CP-20260101-001', 'MN-CP-20260102-002']);
});

test('get_sync_status lists the backlog; get_scene_context carries a compact summary', async () => {
  const f = files();
  f[`${P}00_CURRENT_STATE.md`] = STATE2.replace('`TX-MN-20260101-001` msg 0007', '`CAP-MN-20260101-000001` msg 0004');
  for (let n = 2; n <= 3; n++) f[`${P}transcripts/live/captures/CAP-MN-20260102-00000${n}.md`] = FILES[`${P}transcripts/live/captures/CAP-MN-20260101-000001.md`];
  f[`${P}transcripts/packages.yaml`] = 'packages:\n  - id: TX-1\n    semantic_index: pending\n  - id: TX-2\n    semantic_index: done\n';
  const g = fakeGithub(f);
  const s = await call(g, 'get_sync_status', { pending_threshold: 2 });
  assert.equal(s.status, 'OK');
  assert.deepEqual(s.open_entries.map((e) => e.id), ['MN-CP-20260101-001', 'MN-CP-20260102-002']);
  assert.ok(s.open_entries[0].age_days > 300);
  assert.equal(s.captures_after_endpoint.count, 2);
  assert.equal(s.packages_awaiting_semantic_index, 1);
  assert.equal(s.search_index.status, 'absent');
  assert.equal(s.attention, true);
  assert.match(s.reasons[0], /2 ledger entries/);
  assert.ok(g.calls.every((c) => (c.init.method ?? 'GET') === 'GET'), 'read-only');

  const scene = await call(fakeGithub(f), 'get_scene_context', {});
  assert.deepEqual(scene.backlog, { open_entries: 2, oldest_open_days: scene.backlog.oldest_open_days, captures_after_endpoint: 2, attention: false });
});

test('prepare_sync refuses what §12 forbids, before anything is written', async () => {
  const g = fakeGithub(files());
  const code = async (args, env) => (await call(g, 'prepare_sync', args, env)).code;
  assert.equal(await code(both(), { ...ENV, STORYWEAVE_CHECKPOINT_WRITES: 'disabled' }), 'WRITES_DISABLED');
  assert.equal(await code(both({ entries: [{ id: 'MN-CP-20260102-002', status: 'MERGED' }] })), 'SYNC_ORDER', 'oldest first');
  assert.equal(await code(both({ edits: [{ path: '11_LIVE_SESSION_LEDGER.md', find: 'x', replace: 'y', entries: ['MN-CP-20260101-001'] }] })), 'SYNC_TARGET_INVALID');
  assert.equal(await code(both({ edits: [{ path: 'canons/OLD/03_x.md', find: 'x', replace: 'y', entries: ['MN-CP-20260101-001'] }] })), 'SYNC_TARGET_INVALID');
  assert.equal(await code(both({ edits: both().edits.slice(1) })), 'SYNC_TARGET_UNMET', 'a MERGED entry must reach its targets');
  assert.equal(await code(both({ edits: [{ ...both().edits[0], find: 'Nowhere' }, both().edits[1]] })), 'EDIT_NOT_UNIQUE');
  assert.equal(await code(both({ entries: [{ id: 'MN-CP-20260101-001', status: 'MERGED' }, { id: 'MN-CP-20260102-002', status: 'PARTIAL' }] })), 'SYNC_INVALID', 'PARTIAL names what remains');
  assert.equal(await code(both({ state_edits: [{ find: '**BRANCH GUARD:** MAIN persistent canon only.', replace: '**BRANCH GUARD:** any.' }] })), 'PROTECTED_LINE_CHANGED');
  assert.equal(g.git.refUpdates.length, 0);
});

test('save_sync lands targets, relabels entries and records the sync in one verified commit', async () => {
  const g = fakeGithub(files());
  const prep = await call(g, 'prepare_sync', both());
  assert.equal(prep.status, 'PREPARED');
  assert.equal(prep.sync_id, SYNC);
  assert.equal(prep.review.complete, true);
  assert.deepEqual(prep.review.files_changed, [`${P}03_Relationship_Map.md`, `${P}01_Character_Bible.md`, `${P}00_CURRENT_STATE.md`, `${P}11_LIVE_SESSION_LEDGER.md`]);
  assert.equal(g.git.refUpdates.length, 0, 'prepare writes nothing');

  const v = await call(g, 'save_sync', { plan_token: prep.plan_token });
  assert.equal(v.status, 'SAVED');
  assert.equal(v.verified, true);
  assert.equal(g.git.refUpdates.length, 1, 'one commit');
  assert.match(g.git.refUpdates[0].message, new RegExp(`^MAIN sync SYNC002: \\[CP001, CP002\\] Kitchen evening\\n\\nIDs: ${SYNC}, `));
  assert.match(g.files[`${P}03_Relationship_Map.md`], /Bram stayed the night/);
  const ledger = g.files[`${P}11_LIVE_SESSION_LEDGER.md`];
  assert.match(ledger, new RegExp(`## MN-CP-20260101-001 — kitchen\\n\\*\\*Status:\\*\\* MERGED \\(${SYNC}\\)`));
  assert.match(ledger, new RegExp(`## ${SYNC} — Kitchen evening\\n\\*\\*Status:\\*\\* COMPLETE`));
  assert.deepEqual(openEntries(parseLedger(ledger)), []);
  const state = g.files[`${P}00_CURRENT_STATE.md`];
  assert.match(state, new RegExp(`^\\*\\*Last complete safe-canon sync:\\*\\* \`${SYNC}\`$`, 'm'));
  assert.match(state, new RegExp(`^\\*\\*Latest sync attempt:\\*\\* \`${SYNC}\`$`, 'm'));

  g.git.refUpdates.length = 0;
  assert.equal((await call(g, 'save_sync', { plan_token: prep.plan_token })).status, 'ALREADY_SAVED');
  assert.equal(g.git.refUpdates.length, 0);
});

test('a partial sync keeps the rest open and leaves the last complete sync alone', async () => {
  const g = fakeGithub(files());
  const prep = await call(g, 'prepare_sync', { title: 'Lamp only', entries: [{ id: 'MN-CP-20260101-001', status: 'MERGED' }], edits: both().edits.slice(1) });
  assert.deepEqual(prep.review.still_open, ['MN-CP-20260102-002']);
  const v = await call(g, 'save_sync', { plan_token: prep.plan_token });
  assert.equal(v.complete, false);
  const ledger = g.files[`${P}11_LIVE_SESSION_LEDGER.md`];
  assert.match(ledger, new RegExp(`## ${SYNC} — Lamp only\\n\\*\\*Status:\\*\\* INCOMPLETE — 1 entry still open`));
  assert.deepEqual(openEntries(parseLedger(ledger)).map((e) => e.id), ['MN-CP-20260102-002']);
  assert.match(g.files[`${P}00_CURRENT_STATE.md`], /^\*\*Last complete safe-canon sync:\*\* `MN-SYNC-20260101-001`$/m);

  const g2 = fakeGithub(files());
  const p2 = await call(g2, 'prepare_sync', { title: 'Part', entries: [{ id: 'MN-CP-20260101-001', status: 'MERGED' }, { id: 'MN-CP-20260102-002', status: 'PARTIAL', remaining: 'Relationship map wording' }], edits: both().edits.slice(1) });
  await call(g2, 'save_sync', { plan_token: p2.plan_token });
  assert.match(g2.files[`${P}11_LIVE_SESSION_LEDGER.md`], /## MN-CP-20260102-002 — dinner\n\*\*Status:\*\* PARTIAL \(MN-SYNC-\d{8}-002\) — remaining: Relationship map wording/);
});

test('save_sync: a target changed after prepare is a conflict; an unrelated import is committed over', async () => {
  const g = fakeGithub(files());
  const prep = await call(g, 'prepare_sync', both());
  g.files[`${P}03_Relationship_Map.md`] += '\nOther writer.\n';
  g.advance();
  const c = await call(g, 'save_sync', { plan_token: prep.plan_token });
  assert.equal(c.code, 'SYNC_CONFLICT');
  assert.deepEqual(c.details.changed_paths, [`${P}03_Relationship_Map.md`]);
  assert.equal(g.git.refUpdates.length, 0);

  const g2 = fakeGithub(files());
  const p2 = await call(g2, 'prepare_sync', both());
  g2.git.interveneOnRef.push({ [`${P}transcripts/sessions/z/TX.md`]: 'imported\n' });
  const v = await call(g2, 'save_sync', { plan_token: p2.plan_token });
  assert.equal(v.status, 'SAVED');
  assert.equal(v.rebased_over_commits, 1);
});
