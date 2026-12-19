import { fail } from './errors.mjs';
import { Snapshot } from './snapshot.mjs';
import { branchHead, mutate, toBase64 } from './write.mjs';

const encode = (s) => new TextEncoder().encode(s);

/**
 * One atomic commit of `files` on top of `snapshot`'s commit: blobs, tree, commit, then a non-force
 * ref update. A branch that moved fails with `codes.conflict`; the landed files are re-read and any
 * mismatch fails with `codes.unverified`.
 */
export async function commitFiles(config, fetcher, snapshot, files, message, codes = {}) {
  const { conflict = 'COMMIT_CONFLICT', unverified = 'COMMIT_UNVERIFIED' } = codes;
  const head = snapshot.sha;
  const headCommit = await snapshot.api(`git/commits/${head}`);
  const blobs = [];
  for (const f of files) blobs.push((await mutate(config, fetcher, 'git/blobs', 'POST', { content: toBase64(encode(f.text)), encoding: 'base64' })).sha);
  const tree = await mutate(config, fetcher, 'git/trees', 'POST', {
    base_tree: headCommit.tree.sha,
    tree: files.map((f, i) => ({ path: f.path, mode: '100644', type: 'blob', sha: blobs[i] })),
  });
  const commit = await mutate(config, fetcher, 'git/commits', 'POST', { message, tree: tree.sha, parents: [head] });
  await moveBranch(config, fetcher, head, commit.sha, conflict);

  // Re-read everything at the new commit; success is only what was verified.
  const landed = new Snapshot(config, fetcher, commit.sha);
  for (const f of files) {
    const got = await landed.read(f.path);
    if (got.text !== f.text) fail(unverified, `${f.path} at ${commit.sha} does not match what was sent. Do not report success.`, { commit_sha: commit.sha });
  }
  return { commit_sha: commit.sha, parent_sha: head };
}

/**
 * Non-force ref update from `head` to `target`. When GitHub's answer is lost, re-read the branch:
 * at `target` it landed, still at `head` it did not (send once more), anywhere else it moved.
 */
async function moveBranch(config, fetcher, head, target, conflict) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await mutate(config, fetcher, `git/refs/heads/${config.branch}`, 'PATCH', { sha: target, force: false });
      return;
    } catch (e) {
      if (e.code === 'WRITE_CONFLICT') fail(conflict, 'The branch advanced before the commit could land. Nothing changed; prepare again.');
      if (e.code !== 'WRITE_OUTCOME_UNKNOWN') throw e;
      const now = await branchHead(config, fetcher);
      if (now === target) return;
      if (now !== head) fail(conflict, 'The branch advanced before the commit could land. Nothing changed; prepare again.');
    }
  }
  fail('WRITE_OUTCOME_UNKNOWN', 'GitHub did not answer the branch update twice; the branch is unchanged. Try again shortly.', undefined, { retryable: true });
}
