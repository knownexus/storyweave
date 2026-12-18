import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.mjs';
import { commitFiles } from '../src/commit.mjs';
import { Snapshot } from '../src/snapshot.mjs';
import { FILES, SHA_A, fakeGithub } from './fake-github.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const files = [{ path: 'canons/MAIN/a.md', text: 'alpha\n' }, { path: 'canons/MAIN/b.md', text: 'beta\n' }];
const setup = () => {
  const g = fakeGithub({ ...FILES });
  const config = loadConfig(ENV);
  return { g, config, snapshot: new Snapshot(config, g.fetcher, SHA_A) };
};

test('commitFiles lands two files in one non-force commit on the snapshot sha', async () => {
  const { g, config, snapshot } = setup();
  const r = await commitFiles(config, g.fetcher, snapshot, files, 'msg\n');
  assert.equal(g.git.refUpdates.length, 1);
  assert.deepEqual(g.git.refUpdates[0].paths, files.map((f) => f.path));
  assert.equal(g.git.refUpdates[0].force, false);
  assert.deepEqual(g.git.refUpdates[0].parents, [SHA_A]);
  assert.equal(r.parent_sha, SHA_A);
  assert.equal(r.commit_sha, g.git.refUpdates[0].sha);
  assert.equal(g.files['canons/MAIN/b.md'], 'beta\n');
});

test('a branch that advanced yields COMMIT_CONFLICT, or the supplied code', async () => {
  const { g, config, snapshot } = setup();
  g.git.advanceOnRef = true;
  await assert.rejects(commitFiles(config, g.fetcher, snapshot, files, 'm'), { code: 'COMMIT_CONFLICT' });
  await assert.rejects(commitFiles(config, g.fetcher, snapshot, files, 'm', { conflict: 'X_CONFLICT', unverified: 'X_UNVERIFIED' }), { code: 'X_CONFLICT' });
});
