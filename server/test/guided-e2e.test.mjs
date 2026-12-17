import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleRpc } from '../src/rpc.mjs';
import { fakeGithub } from './fake-github.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };

// The repo's real story.yaml, switched to guided mode.
const GUIDED_STORY = readFileSync(join(ROOT, 'story.yaml'), 'utf8').replace(/^# mode: .*$/m, 'mode: guided');

function repoFiles() {
  const files = {};
  const walk = (dir) => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const rel = `${dir}/${name}`;
      if (name === '__pycache__' || name === '.gitkeep') continue;
      if (statSync(join(ROOT, rel)).isDirectory()) walk(rel);
      else files[rel] = readFileSync(join(ROOT, rel), 'utf8');
    }
  };
  for (const d of ['control', 'canons']) walk(d);
  files['config/voice.yaml'] = readFileSync(join(ROOT, 'docs/examples/voice.yaml'), 'utf8');
  files['config/knowledge.yaml'] = readFileSync(join(ROOT, 'docs/examples/knowledge.yaml'), 'utf8');
  files['story.yaml'] = GUIDED_STORY;
  return files;
}
const call = async (g, name, args = {}, canon = 'EXAMPLE') => (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { canon, ...args } } }, { env: ENV, fetcher: g.fetcher })).result.structuredContent;

test('the e2e story.yaml is the real one in guided mode', () => {
  assert.match(GUIDED_STORY, /^mode: guided$/m);
  assert.notEqual(GUIDED_STORY, readFileSync(join(ROOT, 'story.yaml'), 'utf8'));
});

test('a guided canon with no chapters and no plot file starts at chapter 1 with nothing due', async () => {
  const g = fakeGithub(repoFiles());
  const scene = await call(g, 'get_scene_context', {}, 'MAIN');
  assert.equal(scene.mode, 'guided');
  assert.equal(scene.current_chapter, 1);
  assert.deepEqual(scene.plot_points_due, []);
  assert.equal(scene.last_chapter, null);
  const list = await call(g, 'list_plot_points', {}, 'MAIN');
  assert.equal(list.current_chapter, 1);
  assert.deepEqual(list.points, []);
  assert.deepEqual(list.due, []);
});

test('guided story on the EXAMPLE canon: plan, write two chapters, resolve a point, validate the repo', { skip: spawnSync('python3', ['-c', 'import yaml']).status !== 0 }, async () => {
  const g = fakeGithub(repoFiles());

  const scene = await call(g, 'get_scene_context');
  assert.equal(scene.mode, 'guided');
  assert.equal(scene.current_chapter, 1);
  assert.deepEqual(scene.plot_points_due, [], 'the target-2 lens point is not due in chapter 1');

  const open = await call(g, 'list_plot_points', { status: 'OPEN' });
  assert.equal(open.status, 'OK');
  assert.deepEqual(open.points.map((p) => p.id), ['PP-001', 'PP-002']);

  const added = await call(g, 'update_plot_points', { apply: true, ops: [{ op: 'add', title: 'The keeper returns', type: 'long-term', target: null, involves: ['Ada Vale'], note: 'The old keeper comes back for the lamp.' }] });
  assert.equal(added.status, 'UPDATED', JSON.stringify(added));
  assert.equal(added.verified, true);
  assert.deepEqual(added.points.map((p) => p.id), ['PP-001', 'PP-002', 'PP-003']);

  const ch1 = await call(g, 'save_chapter', { apply: true, title: 'Tea in the Kitchen', text: 'Ada poured the tea.\n\nBram turned the cup in his hands and said nothing about the wire.' });
  assert.equal(ch1.status, 'SAVED', JSON.stringify(ch1));
  assert.equal(ch1.verified, true);
  assert.equal(ch1.chapter, 1);

  const scene2 = await call(g, 'get_scene_context');
  assert.equal(scene2.current_chapter, 2);
  assert.ok(scene2.plot_points_due.some((p) => p.id === 'PP-001' && p.target === 2), JSON.stringify(scene2.plot_points_due));
  assert.equal(scene2.last_chapter.number, 1);

  const ch2 = await call(g, 'save_chapter', { apply: true, title: 'The Lamp Room', text: 'At dusk Ada lit the lamp.\n\nThe crack in the lens stayed her secret.', plot_points_resolved: ['PP-001'] });
  assert.equal(ch2.status, 'SAVED', JSON.stringify(ch2));
  assert.equal(ch2.verified, true);
  assert.equal(ch2.chapter, 2);

  const after = await call(g, 'list_plot_points');
  assert.equal(after.current_chapter, 3);
  assert.equal(after.points.find((p) => p.id === 'PP-001').status, 'RESOLVED');
  assert.ok(!after.due.some((p) => p.id === 'PP-001'));

  // Materialise the final repo and let the real validator judge it.
  const dir = mkdtempSync(join(tmpdir(), 'sw-guided-'));
  try {
    for (const d of ['scripts', 'templates', 'config']) cpSync(join(ROOT, d), join(dir, d), { recursive: true, filter: (s) => !s.includes('__pycache__') });
    for (const [rel, text] of Object.entries(g.files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); }
    const r = spawnSync('python3', ['scripts/validate_storyweave.py', '--root', dir], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
