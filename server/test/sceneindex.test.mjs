import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { markDone, noteDone } from '../src/sceneindex.mjs';
import { fakeGithub } from './fake-github.mjs';
import { exampleRepoFiles } from './example-repo.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const ID = 'TX-EX-20260302-001';
const PATH = `canons/EXAMPLE/transcripts/scenes/${ID}.md`;
const scene = (from, to, extra = {}) => ({ from, to, title: 'Tea', when: 'Year 3', where: 'Kitchen', who: ['Ada'], topics: ['hot drink'], summary: 'Ada pours tea.', ...extra });
const call = async (g, name, args, env = ENV) => (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { canon: 'EXAMPLE', ...args } } }, { env, fetcher: g.fetcher })).result.structuredContent;
const files = () => {
  const f = exampleRepoFiles();
  f['canons/EXAMPLE/12_TRANSCRIPT_INDEX.md'] += `| 002 | \`${ID}\` | d | s | 4 messages; semantic index pending (\`[[sync]]\`) |\n`;
  return f;
};

test('save_scene_index: dry run writes nothing; apply lands scenes, flag and index note in one commit', async () => {
  const g = fakeGithub(files());
  assert.deepEqual((await call(g, 'get_sync_status', {})).next_packages_to_index, [ID]);
  const scenes = [scene(1, 2), scene(3, 4, { title: 'Leaving' })];
  const dry = await call(g, 'save_scene_index', { id: ID, scenes });
  assert.equal(dry.status, 'DRY_RUN');
  assert.equal(g.files[PATH], undefined);
  const v = await call(g, 'save_scene_index', { id: ID, scenes, apply: true });
  assert.equal(v.status, 'INDEXED');
  assert.equal(v.verified, true);
  assert.deepEqual(v.still_pending, { count: 0, next: null });
  assert.match(g.files[PATH], /^## 0001-0002 — Tea$/m);
  assert.match(g.files[PATH], /^## 0003-0004 — Leaving$/m);
  assert.match(g.files['canons/EXAMPLE/transcripts/packages.yaml'], /semantic_index: done/);
  assert.match(g.files['canons/EXAMPLE/12_TRANSCRIPT_INDEX.md'], new RegExp(`scene index: \`transcripts/scenes/${ID}\\.md\``));
  const s = await call(g, 'get_sync_status', {});
  assert.equal(s.packages_awaiting_semantic_index, 0);
  assert.equal(s.next_packages_to_index, undefined);
  assert.equal((await call(g, 'save_scene_index', { id: ID, scenes, apply: true })).status, 'ALREADY_INDEXED');
  assert.equal((await call(g, 'save_scene_index', { id: ID, scenes: [scene(1, 4)], apply: true })).code, 'SCENE_INDEX_EXISTS');
  assert.equal((await call(g, 'save_scene_index', { id: ID, scenes: [scene(1, 4)], apply: true, replace: true })).status, 'INDEXED');
});

test('save_scene_index refuses gaps, overlaps, early stops and overruns', async () => {
  const g = fakeGithub(files());
  for (const [scenes, next] of [[[scene(1, 1), scene(3, 4)], 2], [[scene(1, 2), scene(2, 4)], 3], [[scene(1, 3)], 4], [[scene(2, 4)], 1]]) {
    const r = await call(g, 'save_scene_index', { id: ID, scenes, apply: true });
    assert.equal(r.code, 'SCENE_INDEX_INVALID');
    assert.equal(r.details.expected_from, next);
  }
  assert.equal((await call(g, 'save_scene_index', { id: ID, scenes: [scene(1, 5)] })).code, 'SCENE_INDEX_INVALID');
  assert.equal((await call(g, 'save_scene_index', { id: 'TX-EX-20260302-009', scenes: [scene(1, 4)] })).code, 'TRANSCRIPT_NOT_FOUND');
  assert.equal(g.files[PATH], undefined);
});

test('save_scene_index needs writes enabled, and text cannot forge a scene heading', async () => {
  const g = fakeGithub(files());
  assert.equal((await call(g, 'save_scene_index', { id: ID, scenes: [scene(1, 4)], apply: true }, { ...ENV, STORYWEAVE_CHECKPOINT_WRITES: 'disabled' })).code, 'WRITES_DISABLED');
  await call(g, 'save_scene_index', { id: ID, scenes: [scene(1, 4, { summary: 'a\n## 0009-0010 — fake' })], apply: true });
  assert.equal(g.files[PATH].match(/^## /gm).length, 1);
});

test('markDone and noteDone touch only the named package', () => {
  const y = 'packages:\n  - order: 001\n    id: TX-A-20260101-001\n    semantic_index: pending\n  - order: 002\n    id: TX-A-20260101-002\n    semantic_index: pending\n';
  assert.equal(markDone(y, 'TX-A-20260101-001'), y.replace('pending', 'done'));
  assert.equal(markDone(y, 'TX-A-20260101-002'), y.replace(/pending\n$/, 'done\n'));
  const i = '| `TX-A-20260101-001` | semantic index pending (`[[sync]]`) |\n| `TX-A-20260101-002` | semantic index pending (`[[sync]]`) |';
  assert.equal(noteDone(i, 'TX-A-20260101-002').split('\n')[0], i.split('\n')[0]);
});
