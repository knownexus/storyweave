import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { fakeGithub } from './fake-github.mjs';
import { exampleRepoFiles } from './example-repo.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read' };

function repoFiles(extra = {}) {
  return exampleRepoFiles(extra);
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
