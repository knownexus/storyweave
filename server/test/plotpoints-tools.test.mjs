import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { Snapshot } from '../src/snapshot.mjs';
import { chapterDirPath, listChapters, currentChapter } from '../src/chapters.mjs';
import { readFileSync } from 'node:fs';
import { validateArgs } from '../src/validate.mjs';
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

const wenv = { ...env, GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const callW = async (files, args, e = wenv, tweak = () => {}) => {
  const gh = fakeGithub(files);
  tweak(gh);
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_plot_points', arguments: args } }, { env: e, fetcher: gh.fetcher });
  return { r, gh, s: r.result.structuredContent };
};
const addOp = { op: 'add', title: 'The bridge falls', type: 'upcoming', target: 4, involves: ['Ada'], note: 'big' };

test('update_plot_points dry run writes nothing', async () => {
  const { gh, s } = await callW(guidedFiles(), { ops: [addOp] });
  assert.equal(s.status, 'DRY_RUN');
  assert.equal(gh.git.refUpdates.length, 0);
  assert.deepEqual(s.changes, ['added PP-003 (upcoming): The bridge falls']);
  assert.equal(s.points.length, 3);
});

test('update_plot_points apply with writes disabled', async () => {
  const { s } = await callW(guidedFiles(), { ops: [addOp], apply: true }, env);
  assert.equal(s.code, 'WRITES_DISABLED');
});

test('update_plot_points apply commits one verified file, non-force', async () => {
  const { gh, s } = await callW(guidedFiles(), { ops: [addOp], apply: true });
  assert.equal(s.status, 'UPDATED');
  assert.equal(s.verified, true);
  assert.ok(s.commit_sha);
  assert.equal(gh.git.refUpdates.length, 1);
  const u = gh.git.refUpdates[0];
  assert.equal(u.force, false);
  assert.deepEqual(u.paths, ['canons/MAIN/13_PLOT_POINTS.md']);
  assert.equal(u.message, 'MAIN plot points: added PP-003 (upcoming): The bridge falls');
});

test('update_plot_points creates a missing file from the template header', async () => {
  const files = guidedFiles();
  delete files['canons/MAIN/13_PLOT_POINTS.md'];
  const { gh, s } = await callW(files, { ops: [addOp], apply: true });
  assert.equal(s.status, 'UPDATED');
  assert.deepEqual(gh.git.refUpdates[0].paths, ['canons/MAIN/13_PLOT_POINTS.md']);
  assert.equal(s.points[0].id, 'PP-001');
});

test('update_plot_points header names the real canon id', async () => {
  const files = guidedFiles();
  delete files['canons/MAIN/13_PLOT_POINTS.md'];
  const { gh, s } = await callW(files, { ops: [addOp], apply: true });
  const snap = await Snapshot.open({ repo: 'o/n', branch: 'main', token: 't' }, gh.fetcher);
  const text = (await snap.read('canons/MAIN/13_PLOT_POINTS.md')).text;
  assert.match(text, /^# Plot Points\n\n\*\*BRANCH GUARD:\*\* MAIN persistent canon only/);
  assert.ok(!text.includes('{{'));
  assert.ok(s.status === 'UPDATED');
});

test('update_plot_points rejects empty ops', async () => {
  const { r, s } = await callW(guidedFiles(), { ops: [] });
  assert.equal(r.result.isError, true);
  assert.equal(s.code, 'ARGUMENT_INVALID');
});

test('update_plot_points is WRONG_MODE in roleplay', async () => {
  const { s } = await callW(guidedFiles({ 'story.yaml': 'mode: roleplay\n' }), { ops: [addOp] });
  assert.equal(s.code, 'WRONG_MODE');
});

test('update_plot_points reports COMMIT_CONFLICT when the branch advanced', async () => {
  const { s } = await callW(guidedFiles(), { ops: [addOp], apply: true }, wenv, (gh) => { gh.git.advanceOnRef = true; });
  assert.equal(s.code, 'COMMIT_CONFLICT');
});

test('update_plot_points update op changes status', async () => {
  const { s } = await callW(guidedFiles(), { ops: [{ op: 'update', id: 'PP-001', status: 'RESOLVED' }], apply: true });
  assert.equal(s.status, 'UPDATED');
  assert.equal(s.points.find((p) => p.id === 'PP-001').status, 'RESOLVED');
});

test('update_plot_points can set target to null (unscheduled)', async () => {
  const ops = [{ op: 'update', id: 'PP-001', target: null }];
  const dry = (await callW(guidedFiles(), { ops })).s;
  assert.equal(dry.status, 'DRY_RUN');
  assert.equal(dry.points.find((p) => p.id === 'PP-001').target, null);
  const { gh, s } = await callW(guidedFiles(), { ops, apply: true });
  assert.equal(s.status, 'UPDATED');
  const snap = await Snapshot.open({ repo: 'o/n', branch: 'main', token: 't' }, gh.fetcher);
  const text = (await snap.read('canons/MAIN/13_PLOT_POINTS.md')).text;
  assert.match(text, /## PP-001 [^]*?- \*\*Target:\*\* unscheduled/);
});

test('validateArgs accepts a type array including null; single types unchanged', () => {
  const schema = { type: 'object', properties: { t: { type: ['integer', 'null'], minimum: 0 } } };
  validateArgs(schema, { t: null });
  validateArgs(schema, { t: 3 });
  assert.throws(() => validateArgs(schema, { t: -1 }), /integer in range/);
  assert.throws(() => validateArgs(schema, { t: 'x' }), /integer in range/);
  assert.throws(() => validateArgs({ type: 'object', properties: { t: { type: 'integer' } } }, { t: null }), /integer in range/);
});

test('created plot file header equals the template (placeholder restored)', async () => {
  const files = guidedFiles();
  delete files['canons/MAIN/13_PLOT_POINTS.md'];
  const { gh } = await callW(files, { ops: [addOp], apply: true });
  const snap = await Snapshot.open({ repo: 'o/n', branch: 'main', token: 't' }, gh.fetcher);
  const text = (await snap.read('canons/MAIN/13_PLOT_POINTS.md')).text;
  const header = text.split('\n\n## PP-')[0].replaceAll('MAIN', '{{CANON_ID}}');
  const template = readFileSync(new URL('../../templates/canon/13_PLOT_POINTS.md', import.meta.url), 'utf8');
  assert.equal(header, template.trimEnd());
});

test('update_plot_points apply with writes disabled in roleplay is WRITES_DISABLED', async () => {
  const { s } = await callW(guidedFiles({ 'story.yaml': 'mode: roleplay\n' }), { ops: [addOp], apply: true }, env);
  assert.equal(s.code, 'WRITES_DISABLED');
});

const HAND_PLOT = PLOT.replace('- **Note:** n\n', '- **Note:** n\n  continued by hand\n- **Foo:** bar\n') + '\nFree text the owner wrote at the end.\n';
const KEPT = ['  continued by hand', '- **Foo:** bar', 'Free text the owner wrote at the end.'];

test('update_plot_points on one point keeps hand-written lines of every point in the committed file', async () => {
  const { gh, s } = await callW(guidedFiles({ 'canons/MAIN/13_PLOT_POINTS.md': HAND_PLOT }), { ops: [{ op: 'update', id: 'PP-002', status: 'DUE' }], apply: true });
  assert.equal(s.status, 'UPDATED');
  const text = gh.files['canons/MAIN/13_PLOT_POINTS.md'];
  for (const k of KEPT) assert.ok(text.includes(k), `kept ${JSON.stringify(k)}`);
});

test('save_chapter resolving a point keeps hand-written lines in the committed plot file', async () => {
  const files = guidedFiles({ 'canons/MAIN/13_PLOT_POINTS.md': HAND_PLOT });
  const gh = fakeGithub(files);
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_chapter', arguments: { title: 'Three', text: 'Rain.', plot_points_resolved: ['PP-002'], apply: true } } }, { env: wenv, fetcher: gh.fetcher });
  assert.equal(r.result.structuredContent.status, 'SAVED', JSON.stringify(r.result.structuredContent));
  const text = gh.files['canons/MAIN/13_PLOT_POINTS.md'];
  assert.match(text, /## PP-002 — Later thing\n\n- \*\*Type:\*\* long-term\n- \*\*Status:\*\* RESOLVED/);
  for (const k of KEPT) assert.ok(text.includes(k), `kept ${JSON.stringify(k)}`);
});
