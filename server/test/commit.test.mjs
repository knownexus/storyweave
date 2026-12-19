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

test('another writer committing unrelated files first: the save is re-committed on the new head', async () => {
  const { g, config, snapshot } = setup();
  g.git.interveneOnRef.push({ 'canons/MAIN/transcripts/sessions/y/shard.md': 'imported\n' });
  const r = await commitFiles(config, g.fetcher, snapshot, files, 'msg\n');
  assert.equal(r.rebased, 1);
  assert.equal(r.base_sha, SHA_A);
  assert.notEqual(r.parent_sha, SHA_A);
  assert.deepEqual(r.committed_over, ['canons/MAIN/transcripts/sessions/y/shard.md']);
  assert.equal(g.git.refUpdates.length, 1);
  assert.deepEqual(g.git.refUpdates[0].parents, [r.parent_sha]);
  assert.equal(g.files['canons/MAIN/a.md'], 'alpha\n');
  assert.equal(g.files['canons/MAIN/transcripts/sessions/y/shard.md'], 'imported\n', 'the other commit is kept');
});

test('another writer changing a written file first: conflict, nothing written, path named', async () => {
  const { g, config, snapshot } = setup();
  g.git.interveneOnRef.push({ 'canons/MAIN/b.md': 'theirs\n' });
  await assert.rejects(commitFiles(config, g.fetcher, snapshot, files, 'm'), (e) => e.code === 'COMMIT_CONFLICT' && e.details.changed_paths[0] === 'canons/MAIN/b.md');
  assert.equal(g.git.refUpdates.length, 0);
  assert.equal(g.files['canons/MAIN/b.md'], 'theirs\n');
});

test('a watched prefix changing first is a conflict too', async () => {
  const { g, config, snapshot } = setup();
  g.git.interveneOnRef.push({ 'canons/MAIN/transcripts/live/captures/CAP-MN-20260101-000002.md': 'x' });
  await assert.rejects(commitFiles(config, g.fetcher, snapshot, files, 'm', { watch: ['canons/MAIN/transcripts/live/captures/'] }), { code: 'COMMIT_CONFLICT' });
  assert.equal(g.git.refUpdates.length, 0);
});

test('a branch that keeps moving gives up after three tries with a retryable conflict', async () => {
  const { g, config, snapshot } = setup();
  for (let i = 0; i < 3; i++) g.git.interveneOnRef.push({ [`canons/MAIN/other${i}.md`]: 'x' });
  await assert.rejects(commitFiles(config, g.fetcher, snapshot, files, 'm'), (e) => e.code === 'COMMIT_CONFLICT' && e.retryable === true);
  assert.equal(g.git.refUpdates.length, 0);
});

test('when GitHub cannot list what changed, the save is not re-committed', async () => {
  const { g, config, snapshot } = setup();
  g.git.interveneOnRef.push({ 'canons/MAIN/c.md': 'x' });
  g.git.compareUnknown = true;
  await assert.rejects(commitFiles(config, g.fetcher, snapshot, files, 'm'), { code: 'COMMIT_CONFLICT' });
  assert.equal(g.git.refUpdates.length, 0);
});
