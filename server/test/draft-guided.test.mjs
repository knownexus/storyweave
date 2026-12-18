import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleRpc } from '../src/rpc.mjs';
import { fakeGithub } from './fake-github.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read' };

function repoFiles(extra = {}) {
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
  return { ...files, ...extra };
}
const call = async (g, args) => (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'validate_draft', arguments: { canon: 'EXAMPLE', ...args } } }, { env: ENV, fetcher: g.fetcher })).result.structuredContent;

test('guided mode drops the player-character agency check but keeps the others', async () => {
  const g = fakeGithub(repoFiles({ 'story.yaml': 'mode: guided\n' }));
  const agency = await call(g, { draft: 'Ada Vale: I will take the lamp room.' });
  assert.equal(agency.mode, 'guided');
  assert.equal(agency.disposition, 'PASS_BOUNDED');
  assert.ok(!agency.issues.some((i) => i.code === 'PLAYER_AGENCY'));
  assert.ok(!agency.coverage.checks_run.includes('player-character agency'));
  assert.ok(agency.coverage.checks_run.includes('knowledge leakage (bounded)'));
  const leak = await call(g, { draft: 'Bram: The lamp is cracked, I can tell.' });
  assert.equal(leak.disposition, 'BLOCK');
  assert.equal(leak.issues[0].code, 'KNOWLEDGE_LEAK');
});

test('roleplay mode still raises PLAYER_AGENCY and reports its mode', async () => {
  for (const extra of [{}, { 'story.yaml': 'mode: roleplay\n' }]) {
    const g = fakeGithub(repoFiles(extra));
    const agency = await call(g, { draft: 'Ada Vale: I will take the lamp room.' });
    assert.equal(agency.mode, 'roleplay');
    assert.deepEqual(agency.issues.map((i) => i.code), ['PLAYER_AGENCY']);
    assert.ok(agency.coverage.checks_run.includes('player-character agency'));
  }
});
