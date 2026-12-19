import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleRpc } from '../src/rpc.mjs';
import { fakeGithub } from './fake-github.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };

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
  return files;
}
const call = async (g, name, args = {}) => (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: name === 'save_checkpoint' ? args : { canon: 'EXAMPLE', ...args } } }, { env: ENV, fetcher: g.fetcher })).result.structuredContent;

test('the EXAMPLE canon works with every read tool', async () => {
  const g = fakeGithub(repoFiles());
  const scene = await call(g, 'get_scene_context');
  assert.equal(scene.canon, 'EXAMPLE');
  assert.equal(scene.scene.checkpoint, 'EX-CP-20260302-001');
  assert.equal(scene.scene.saved_endpoint, 'TX-EX-20260302-001#0004');
  assert.deepEqual(scene.pending_ledger_entries.map((p) => p.heading.split(' — ')[0]), ['EX-CP-20260302-001']);

  const hit = await call(g, 'continuity_lookup', { query: 'brass wire' });
  assert.equal(hit.status, 'OK');
  assert.ok(hit.results.some((r) => r.path === 'canons/EXAMPLE/01_Character_Bible.md'));

  const know = await call(g, 'get_knowledge_context');
  assert.deepEqual(know.characters, ['Ada Vale', 'Bram']);
  assert.ok(know.facts.some((f) => f.character === 'Bram' && f.state === 'UNKNOWN' && f.statement === 'the lamp is cracked'));
  assert.deepEqual(know.conflicts, []);
  assert.deepEqual(know.unresolved, []);

  const leak = await call(g, 'validate_draft', { draft: 'Bram: The lamp is cracked, I can tell.' });
  assert.equal(leak.disposition, 'BLOCK');
  assert.equal(leak.issues[0].code, 'KNOWLEDGE_LEAK');
  const agency = await call(g, 'validate_draft', { draft: 'Ada Vale: I will take the lamp room.' });
  assert.deepEqual(agency.issues.map((i) => i.code), ['PLAYER_AGENCY']);
  assert.equal((await call(g, 'validate_draft', { draft: 'Bram turned the cup in his hands.' })).disposition, 'PASS_BOUNDED');
  assert.ok(g.calls.every((c) => c.init.method === 'GET'));
});

test('a checkpoint on the EXAMPLE canon saves a state that passes scene_registry --check', { skip: spawnSync('python3', ['-c', 'import yaml']).status !== 0 }, async () => {
  const files = repoFiles();
  const g = fakeGithub(files);
  // Capture first, as the skill instructs, so the checkpoint can cite a committed capture.
  const cap = await call(g, 'capture_visible_tail', { apply: true, visible_tail: [{ role: 'user', text: 'We climb to the lamp room.' }, { role: 'assistant', text: 'Bram follows, counting the steps.' }] });
  assert.equal(cap.status, 'CAPTURED');
  const id = `EX-CP-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-002`;
  const prep = await call(g, 'prepare_checkpoint', {
    capture_id: cap.capture_id, scene: 'Up to the lamp room',
    state_edits: [
      { find: '`EX-CP-20260302-001` — tea in the lighthouse kitchen', replace: `\`${id}\` — the lamp room` },
      { find: '`TX-EX-20260302-001` msg 0004 — Bram stares at the brass wire; the lamp room door creaks.', replace: `\`${cap.capture_id}\` msg 0002 — Bram follows Ada up the stairs.` },
      { find: '**Location:** Lighthouse Kitchen.', replace: '**Location:** The lamp room.' },
    ],
    entry: { title: 'Up to the lamp room', summary: 'Ada leads Bram up to the lamp room.', targets: [] },
  });
  assert.equal(prep.status, 'PREPARED', JSON.stringify(prep));
  assert.equal(prep.review.scene_ids_block.location_id, 'LOC-lamp-room');
  const saved = await call(g, 'save_checkpoint', { plan_token: prep.plan_token });
  assert.equal(saved.status, 'SAVED', JSON.stringify(saved));

  // Materialise the post-save repo and let the Python validators judge it.
  const { mkdtempSync, mkdirSync, writeFileSync, cpSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'sw-ex-'));
  for (const [rel, text] of Object.entries(g.files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); }
  cpSync(join(ROOT, 'control/tools'), join(dir, 'control/tools'), { recursive: true, filter: (s) => !s.includes('__pycache__') });
  const r = spawnSync('python3', ['control/tools/scene_registry.py', '--check', '--canon', 'EXAMPLE', '--root', '.'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('the EXAMPLE canon syncs its open checkpoint end to end', async () => {
  const g = fakeGithub(repoFiles());
  const status = await call(g, 'get_sync_status');
  assert.deepEqual(status.open_entries.map((e) => [e.id, e.targets]), [['EX-CP-20260302-001', ['03_Relationship_Map.md']]]);
  const prep = await call(g, 'prepare_sync', {
    title: 'Storm night',
    entries: [{ id: 'EX-CP-20260302-001', status: 'MERGED' }],
    edits: [{ path: '03_Relationship_Map.md', find: '| Host and stranger; no shared history |', replace: '| Host and stranger; Bram is sheltering at Grey Point |', entries: ['EX-CP-20260302-001'] }],
  });
  assert.equal(prep.status, 'PREPARED', JSON.stringify(prep));
  const saved = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_sync', arguments: { plan_token: prep.plan_token } } }, { env: ENV, fetcher: g.fetcher });
  assert.equal(saved.result.structuredContent.status, 'SAVED');
  assert.equal((await call(g, 'get_sync_status')).open_entries.length, 0);
  assert.equal((await call(g, 'get_scene_context')).pending_ledger_entries.length, 0);
});
