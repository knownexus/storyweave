import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { Snapshot } from '../src/snapshot.mjs';
import { chapterDirPath, listChapters, currentChapter } from '../src/chapters.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';

const PLOT = `# Plot Points

## PP-001 — The storm breaks

- **Type:** upcoming
- **Status:** OPEN
- **Target:** 3
- **Involves:** Ada
- **Note:** n
- **Added:** chapter 1

## PP-002 — Later thing

- **Type:** long-term
- **Status:** OPEN
- **Target:** 9
- **Involves:**
- **Note:**
- **Added:** chapter 1
`;
const guidedFiles = (extra = {}) => ({
  ...FILES,
  'story.yaml': 'mode: guided\n',
  'canons/MAIN/13_PLOT_POINTS.md': PLOT,
  'canons/MAIN/chapters/01_arrival.md': 'a',
  'canons/MAIN/chapters/02_storm.r2.md': 'b2',
  'canons/MAIN/chapters/02_storm.md': 'b',
  'canons/MAIN/chapters/notes.txt': 'x',
  ...extra,
});
const env = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_test' };
const call = async (files, name, args = {}) => {
  const gh = fakeGithub(files);
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { env, fetcher: gh.fetcher });
  return { r, calls: gh.calls };
};

test('chapters: list and current', async () => {
  const snap = await Snapshot.open({ repo: 'o/n', branch: 'main', token: 't' }, fakeGithub(guidedFiles()).fetcher);
  const dir = chapterDirPath({ path: 'canons/MAIN' }, { chapter_dir: 'chapters' });
  const ch = await listChapters(snap, dir);
  assert.deepEqual(ch.map((c) => [c.number, c.revision]), [[1, 1], [2, 1], [2, 2]]);
  assert.equal(currentChapter(ch), 3);
  assert.equal(currentChapter([]), 1);
});

test('list_plot_points returns due and filters', async () => {
  const { r, calls } = await call(guidedFiles(), 'list_plot_points');
  const s = r.result.structuredContent;
  assert.equal(s.status, 'OK');
  assert.equal(s.current_chapter, 3);
  assert.equal(s.points.length, 2);
  assert.deepEqual(s.due.map((p) => p.id), ['PP-001']);
  assert.ok(calls.every((c) => (c.init.method ?? 'GET') === 'GET'));
  const f = (await call(guidedFiles(), 'list_plot_points', { type: 'long-term' })).r.result.structuredContent;
  assert.deepEqual(f.points.map((p) => p.id), ['PP-002']);
  const g = (await call(guidedFiles(), 'list_plot_points', { status: 'DUE' })).r.result.structuredContent;
  assert.equal(g.points.length, 0);
});

test('list_plot_points is WRONG_MODE in roleplay', async () => {
  const { r } = await call(guidedFiles({ 'story.yaml': 'mode: roleplay\n' }), 'list_plot_points');
  assert.equal(r.result.isError, true);
  assert.equal(r.result.structuredContent.code, 'WRONG_MODE');
});

test('guided story without plot file is empty', async () => {
  const files = guidedFiles();
  delete files['canons/MAIN/13_PLOT_POINTS.md'];
  const s = (await call(files, 'list_plot_points')).r.result.structuredContent;
  assert.deepEqual([s.points, s.due], [[], []]);
});

test('scene context gains guided fields only in guided mode', async () => {
  const s = (await call(guidedFiles(), 'get_scene_context')).r.result.structuredContent;
  assert.equal(s.current_chapter, 3);
  assert.deepEqual(s.plot_points_due.map((p) => p.id), ['PP-001']);
  assert.deepEqual(s.last_chapter, { number: 2, path: 'canons/MAIN/chapters/02_storm.r2.md' });
  const rp = (await call(guidedFiles({ 'story.yaml': 'mode: roleplay\n' }), 'get_scene_context')).r.result.structuredContent;
  for (const k of ['current_chapter', 'plot_points_due', 'last_chapter']) assert.ok(!(k in rp));
});
