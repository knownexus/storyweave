import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { Snapshot } from '../src/snapshot.mjs';
import { renderChapter } from '../src/chapters.mjs';
import { parsePlotPoints } from '../src/plotpoints.mjs';
import { pendingEntries } from '../src/scene.mjs';
import { parseYaml } from '../src/config-yaml.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

## PP-003 — Already done

- **Type:** immediate
- **Status:** RESOLVED
- **Target:** 1
- **Involves:**
- **Note:**
- **Added:** chapter 1
`;
const CH1 = '---\nchapter: 1\ntitle: "Arrival"\nrevision: 1\n---\n\n# Chapter 1 — Arrival\n\nThey came.\n';
const CH2 = '---\nchapter: 2\ntitle: "Storm"\nrevision: 1\n---\n\n# Chapter 2 — Storm\n\nIt rained.\n';
const guidedFiles = (extra = {}) => ({
  ...FILES,
  'story.yaml': 'mode: guided\nguided:\n  pov: [Ada]\n',
  'canons/MAIN/13_PLOT_POINTS.md': PLOT,
  'canons/MAIN/chapters/01_arrival.md': CH1,
  'canons/MAIN/chapters/02_storm.md': CH2,
  ...extra,
});
const env = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_test' };
const wenv = { ...env, GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const save = async (files, args, e = wenv, tweak = () => {}) => {
  const gh = fakeGithub(files);
  tweak(gh);
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_chapter', arguments: args } }, { env: e, fetcher: gh.fetcher });
  return { r, gh, s: r.result.structuredContent };
};
const readAt = async (gh, path) => (await (await Snapshot.open({ repo: 'o/n', branch: 'main', token: 't' }, gh.fetcher)).read(path)).text;
const frontMatter = (text) => {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, 'front matter present');
  return parseYaml(m[1], 'front matter');
};
const base = { title: 'The Storm Breaks', text: 'Thunder.\n\nAda ran for the lamp.' };

test('renderChapter: front matter, heading, text', () => {
  const out = renderChapter({ chapter: 3, title: 'The Storm Breaks', pov: ['Ada'], plot_points_advanced: ['PP-002'], plot_points_resolved: ['PP-001'], saved_at: '2026-12-17T10:00:00.000Z', revision: 1 }, 'Thunder.');
  assert.equal(out, '---\nchapter: 3\ntitle: "The Storm Breaks"\npov: ["Ada"]\nplot_points_advanced: ["PP-002"]\nplot_points_resolved: ["PP-001"]\nsaved_at: 2026-12-17T10:00:00.000Z\nrevision: 1\n---\n\n# Chapter 3 — The Storm Breaks\n\nThunder.\n');
  assert.deepEqual(frontMatter(out), { chapter: 3, title: 'The Storm Breaks', pov: ['Ada'], plot_points_advanced: ['PP-002'], plot_points_resolved: ['PP-001'], saved_at: '2026-12-17T10:00:00.000Z', revision: 1 });
});

test('save_chapter dry run lists three files and writes nothing', async () => {
  const { gh, s } = await save(guidedFiles(), { ...base, plot_points_resolved: ['PP-001'] });
  assert.equal(s.status, 'DRY_RUN');
  assert.equal(s.chapter, 3);
  assert.equal(s.path, 'canons/MAIN/chapters/03_the-storm-breaks.md');
  assert.deepEqual(s.files, ['canons/MAIN/chapters/03_the-storm-breaks.md', 'canons/MAIN/11_LIVE_SESSION_LEDGER.md', 'canons/MAIN/13_PLOT_POINTS.md']);
  assert.equal(gh.git.refUpdates.length, 0);
  assert.ok(gh.calls.every((c) => (c.init.method ?? 'GET') === 'GET'));
  assert.equal(s.commit_sha, undefined);
});

test('save_chapter apply commits chapter, ledger and plot file in one verified commit', async () => {
  const { gh, s } = await save(guidedFiles(), { ...base, plot_points_advanced: ['PP-002'], plot_points_resolved: ['PP-001'], apply: true });
  assert.equal(s.status, 'SAVED');
  assert.equal(s.verified, true);
  assert.ok(s.commit_sha);
  assert.equal(s.canon, 'MAIN');
  assert.equal(gh.git.refUpdates.length, 1);
  const u = gh.git.refUpdates[0];
  assert.equal(u.force, false);
  assert.deepEqual(u.paths, ['canons/MAIN/chapters/03_the-storm-breaks.md', 'canons/MAIN/11_LIVE_SESSION_LEDGER.md', 'canons/MAIN/13_PLOT_POINTS.md']);
  const chapter = await readAt(gh, 'canons/MAIN/chapters/03_the-storm-breaks.md');
  const fm = frontMatter(chapter);
  assert.equal(fm.chapter, 3);
  assert.equal(fm.title, 'The Storm Breaks');
  assert.deepEqual(fm.pov, ['Ada']);
  assert.deepEqual(fm.plot_points_advanced, ['PP-002']);
  assert.deepEqual(fm.plot_points_resolved, ['PP-001']);
  assert.equal(fm.revision, 1);
  assert.match(String(fm.saved_at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(chapter.endsWith('\n---\n\n# Chapter 3 — The Storm Breaks\n\nThunder.\n\nAda ran for the lamp.\n'));
  const points = parsePlotPoints(await readAt(gh, 'canons/MAIN/13_PLOT_POINTS.md'));
  assert.equal(points.find((p) => p.id === 'PP-001').status, 'RESOLVED');
  assert.equal(points.find((p) => p.id === 'PP-002').status, 'OPEN');
  const ledger = await readAt(gh, 'canons/MAIN/11_LIVE_SESSION_LEDGER.md');
  assert.ok(ledger.startsWith(FILES['canons/MAIN/11_LIVE_SESSION_LEDGER.md'].trimEnd()));
  assert.ok(ledger.endsWith('\n\n## MN-CH-03 — The Storm Breaks\n**Status:** SAVED\n\n- canons/MAIN/chapters/03_the-storm-breaks.md\n'));
  assert.equal(pendingEntries(ledger).length, pendingEntries(FILES['canons/MAIN/11_LIVE_SESSION_LEDGER.md']).length);
});

test('save_chapter without plot points commits chapter and ledger only; pov override', async () => {
  const { gh, s } = await save(guidedFiles(), { ...base, pov: ['Bram'], apply: true });
  assert.equal(s.status, 'SAVED');
  assert.deepEqual(gh.git.refUpdates[0].paths, ['canons/MAIN/chapters/03_the-storm-breaks.md', 'canons/MAIN/11_LIVE_SESSION_LEDGER.md']);
  assert.deepEqual(frontMatter(await readAt(gh, s.path)).pov, ['Bram']);
});

test('save_chapter: existing number without revise is CHAPTER_EXISTS', async () => {
  const { gh, s } = await save(guidedFiles(), { ...base, number: 2, apply: true });
  assert.equal(s.code, 'CHAPTER_EXISTS');
  assert.equal(gh.git.refUpdates.length, 0);
  // A second save of the same number after a first save also fails.
  const files = guidedFiles();
  const first = await save(files, { ...base, apply: true });
  assert.equal(first.s.status, 'SAVED');
  const again = await save(first.gh.files, { ...base, number: 3, apply: true });
  assert.equal(again.s.code, 'CHAPTER_EXISTS');
});

test('save_chapter revise writes r2 then r3 and leaves earlier files byte-identical', async () => {
  const files = guidedFiles();
  const { gh, s } = await save(files, { title: 'Storm', text: 'It poured.', number: 2, revise: true, apply: true });
  assert.equal(s.status, 'SAVED');
  assert.equal(s.path, 'canons/MAIN/chapters/02_storm.r2.md');
  assert.deepEqual(gh.git.refUpdates[0].paths, ['canons/MAIN/chapters/02_storm.r2.md', 'canons/MAIN/11_LIVE_SESSION_LEDGER.md']);
  assert.equal(gh.files['canons/MAIN/chapters/02_storm.md'], CH2);
  assert.equal(frontMatter(await readAt(gh, s.path)).revision, 2);
  const next = await save(gh.files, { title: 'Storm Again', text: 'It poured more.', number: 2, revise: true, apply: true });
  assert.equal(next.s.path, 'canons/MAIN/chapters/02_storm-again.r3.md');
  assert.equal(frontMatter(await readAt(next.gh, next.s.path)).revision, 3);
  assert.equal(next.gh.files['canons/MAIN/chapters/02_storm.md'], CH2);
  assert.ok(!next.gh.git.refUpdates[0].paths.includes('canons/MAIN/chapters/02_storm.r2.md'));
});

test('save_chapter revise of a chapter that does not exist is CHAPTER_NOT_FOUND', async () => {
  const { s } = await save(guidedFiles(), { ...base, number: 3, revise: true });
  assert.equal(s.code, 'CHAPTER_NOT_FOUND');
});

test('save_chapter refuses to skip ahead of the current chapter', async () => {
  const { s } = await save(guidedFiles(), { ...base, number: 5 });
  assert.equal(s.code, 'CHAPTER_INVALID');
});

test('save_chapter first chapter on a canon with no chapters dir is number 1', async () => {
  const files = guidedFiles();
  delete files['canons/MAIN/chapters/01_arrival.md'];
  delete files['canons/MAIN/chapters/02_storm.md'];
  const { s } = await save(files, { title: 'Begin', text: 'Once.', apply: true });
  assert.equal(s.status, 'SAVED');
  assert.equal(s.chapter, 1);
  assert.equal(s.path, 'canons/MAIN/chapters/01_begin.md');
});

test('save_chapter rejects text with a --- line or a ## heading', async () => {
  for (const text of ['a\n---\nb', 'a\r\n---  \r\nb', '## Heading\nx', 'x\n## Scene two']) {
    const { gh, s } = await save(guidedFiles(), { ...base, text, apply: true });
    assert.equal(s.code, 'CHAPTER_INVALID', JSON.stringify(text));
    assert.equal(gh.calls.length, 0, 'rejected before any GitHub call');
  }
  // Other markdown is fine.
  const ok = await save(guidedFiles(), { ...base, text: '### A sub heading\n\n----\n\n# not a ledger heading' });
  assert.equal(ok.s.status, 'DRY_RUN');
});

test('save_chapter collapses multi-line title and pov so front matter and ledger stay intact', async () => {
  const { gh, s } = await save(guidedFiles(), { title: 'The Storm\n---\n## MN-CP-X — fake', text: 'Body.', pov: ['Ada\n---', 'Bram "B"'], apply: true });
  assert.equal(s.status, 'SAVED');
  const chapter = await readAt(gh, s.path);
  const fm = frontMatter(chapter);
  assert.equal(fm.title, 'The Storm --- ## MN-CP-X — fake');
  assert.deepEqual(fm.pov, ['Ada ---', 'Bram "B"']);
  assert.equal(chapter.split('\n').filter((l) => l === '---').length, 2);
  const ledger = await readAt(gh, 'canons/MAIN/11_LIVE_SESSION_LEDGER.md');
  const headings = ledger.split('\n').filter((l) => l.startsWith('## '));
  assert.deepEqual(headings.slice(-1), ['## MN-CH-03 — The Storm --- ## MN-CP-X — fake']);
  assert.equal(headings.length, 3);
  assert.equal(pendingEntries(ledger).length, 1);
});

test('save_chapter rejects an empty title and bad plot point IDs', async () => {
  assert.equal((await save(guidedFiles(), { ...base, title: ' \n ' })).s.code, 'CHAPTER_INVALID');
  assert.equal((await save(guidedFiles(), { ...base, text: '\n  \n' })).s.code, 'CHAPTER_INVALID');
  const injected = await save(guidedFiles(), { ...base, plot_points_advanced: ['PP-001\n---'] });
  assert.equal(injected.r.result.isError, true);
});

test('save_chapter: unknown plot point IDs are PLOTPOINT_UNKNOWN; closed ones PLOTPOINT_CLOSED', async () => {
  assert.equal((await save(guidedFiles(), { ...base, plot_points_resolved: ['PP-099'] })).s.code, 'PLOTPOINT_UNKNOWN');
  assert.equal((await save(guidedFiles(), { ...base, plot_points_advanced: ['PP-099'] })).s.code, 'PLOTPOINT_UNKNOWN');
  assert.equal((await save(guidedFiles(), { ...base, plot_points_resolved: ['PP-003'] })).s.code, 'PLOTPOINT_CLOSED');
  const files = guidedFiles();
  delete files['canons/MAIN/13_PLOT_POINTS.md'];
  assert.equal((await save(files, { ...base, plot_points_advanced: ['PP-001'] })).s.code, 'PLOTPOINT_UNKNOWN');
});

test('save_chapter is WRONG_MODE in roleplay', async () => {
  const { s } = await save(guidedFiles({ 'story.yaml': 'mode: roleplay\n' }), base);
  assert.equal(s.code, 'WRONG_MODE');
});

test('save_chapter apply with writes disabled is WRITES_DISABLED before any GitHub call', async () => {
  const { gh, s } = await save(guidedFiles(), { ...base, apply: true }, env);
  assert.equal(s.code, 'WRITES_DISABLED');
  assert.equal(gh.calls.length, 0);
});

test('save_chapter reports COMMIT_CONFLICT when the branch advanced and overwrites nothing', async () => {
  const { gh, s } = await save(guidedFiles(), { ...base, apply: true }, wenv, (g) => { g.git.advanceOnRef = true; });
  assert.equal(s.code, 'COMMIT_CONFLICT');
  assert.equal(gh.git.refUpdates.length, 0);
  assert.ok(!('canons/MAIN/chapters/03_the-storm-breaks.md' in gh.files));
});

test('save_chapter slug: lower-case, non-alphanumerics to -, max 40 chars', async () => {
  const long = { ...base, title: 'A Very, Very Long Title That Goes On And On Forever!' };
  const s = (await save(guidedFiles(), long)).s;
  const slug = s.path.split('/').pop().replace(/^03_|\.md$/g, '');
  assert.ok(slug.length <= 40);
  assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.equal(slug, 'a-very-very-long-title-that-goes-on-and');
  const odd = (await save(guidedFiles(), { ...base, title: '¡¿?!' })).s;
  assert.equal(odd.path, 'canons/MAIN/chapters/03_chapter.md');
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const noYaml = spawnSync('python3', ['-c', 'import yaml']).status !== 0;

test('save_chapter: C1 control characters (U+0080-U+009F, U+007F) in title and pov cannot break the validator', { skip: noYaml }, async () => {
  const { gh, s } = await save(guidedFiles(), { title: 'Storm\u0085Night\u0080\u007f end', text: 'Body.', pov: ['Ada\u009f'], apply: true });
  assert.equal(s.status, 'SAVED', JSON.stringify(s));
  const chapter = await readAt(gh, s.path);
  assert.ok(!/[\u007f-\u009f]/.test(chapter), 'no raw C1 controls in the chapter file');
  const ledger = await readAt(gh, 'canons/MAIN/11_LIVE_SESSION_LEDGER.md');
  assert.ok(!/[\u007f-\u009f]/.test(ledger), 'no raw C1 controls in the ledger');
  assert.equal(frontMatter(chapter).title, 'Storm Night end');
  const py = "import sys, json; sys.path.insert(0, 'scripts'); from validate_storyweave import check_chapter; t = sys.stdin.read(); print(json.dumps(check_chapter('x', sys.argv[1], t)))";
  const r = spawnSync('python3', ['-c', py, s.path.split('/').pop()], { cwd: ROOT, input: chapter, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), []);
});

test('save_chapter: the ledger heading of a revision is marked (rN); revision 1 is not', async () => {
  const { gh, s } = await save(guidedFiles(), { title: 'Storm', text: 'It poured.', number: 2, revise: true, apply: true });
  assert.equal(s.status, 'SAVED');
  assert.equal(s.ledger_append, '## MN-CH-02 — Storm (r2)\n**Status:** SAVED\n\n- canons/MAIN/chapters/02_storm.r2.md\n');
  const ledger = await readAt(gh, 'canons/MAIN/11_LIVE_SESSION_LEDGER.md');
  assert.ok(ledger.endsWith('\n\n## MN-CH-02 — Storm (r2)\n**Status:** SAVED\n\n- canons/MAIN/chapters/02_storm.r2.md\n'));
  const first = await save(guidedFiles(), { ...base });
  assert.match(first.s.ledger_append, /^## MN-CH-03 — The Storm Breaks\n/);
});
