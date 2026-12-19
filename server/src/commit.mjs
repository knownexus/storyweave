import { fail } from './errors.mjs';
import { request } from './github.mjs';
import { Snapshot } from './snapshot.mjs';
import { branchHead, mutate, toBase64 } from './write.mjs';

const encode = (s) => new TextEncoder().encode(s);
const REBASES = 3; // how many times another writer may move the branch before we give up
const COMPARE_MAX = 300; // GitHub lists at most 300 files in a comparison; more means "unknown"

/**
 * One atomic commit of `files` on top of `snapshot`'s commit: blobs, tree, commit, then a non-force
 * ref update. When another writer moved the branch first (an import, a rotation, a capture), GitHub
 * is asked what changed since `snapshot`: if none of the written files and none of `watch` (exact
 * paths, or prefixes ending in '/') changed, the same files are committed again on the new head, up
 * to REBASES times. Otherwise it fails with `conflict`. Landed files are re-read; a mismatch fails
 * with `unverified`.
 */
export async function commitFiles(config, fetcher, snapshot, files, message, options = {}) {
  const { conflict = 'COMMIT_CONFLICT', unverified = 'COMMIT_UNVERIFIED', watch = [] } = options;
  const written = new Set(files.map((f) => f.path));
  const guarded = (p) => written.has(p) || watch.some((w) => (w.endsWith('/') ? p.startsWith(w) : p === w));
  const blobs = [];
  for (const f of files) blobs.push((await mutate(config, fetcher, 'git/blobs', 'POST', { content: toBase64(encode(f.text)), encoding: 'base64' })).sha);

  let parent = snapshot.sha;
  let skipped = [];
  for (let attempt = 0; ; attempt++) {
    const parentCommit = await snapshot.api(`git/commits/${parent}`);
    const tree = await mutate(config, fetcher, 'git/trees', 'POST', {
      base_tree: parentCommit.tree.sha,
      tree: files.map((f, i) => ({ path: f.path, mode: '100644', type: 'blob', sha: blobs[i] })),
    });
    const commit = await mutate(config, fetcher, 'git/commits', 'POST', { message, tree: tree.sha, parents: [parent] });
    const moved = await moveBranch(config, fetcher, parent, commit.sha, conflict);
    if (!moved) {
      // Re-read everything at the new commit; success is only what was verified.
      const landed = new Snapshot(config, fetcher, commit.sha);
      for (const f of files) {
        const got = await landed.read(f.path);
        if (got.text !== f.text) fail(unverified, `${f.path} at ${commit.sha} does not match what was sent. Do not report success.`, { commit_sha: commit.sha });
      }
      return { commit_sha: commit.sha, parent_sha: parent, base_sha: snapshot.sha, rebased: attempt, ...(skipped.length ? { committed_over: skipped } : {}) };
    }
    const changed = await changedSince(config, fetcher, snapshot.sha, moved);
    if (!changed) fail(conflict, 'The branch moved before the commit could land and GitHub could not say what changed. Nothing was written; prepare again.');
    const clash = changed.filter(guarded);
    if (clash.length) fail(conflict, `The branch moved before the commit could land and changed ${clash.length} file(s) this save depends on. Nothing was written; re-read them and prepare again.`, { changed_paths: clash.slice(0, 10) });
    if (attempt + 1 >= REBASES) fail(conflict, `The branch kept moving (${REBASES} times) while saving. Nothing was written; try again shortly.`, undefined, { retryable: true });
    skipped = changed.slice(0, 10);
    parent = moved;
  }
}

/** Paths changed between two commits, or null when GitHub cannot say (diverged, too many, failed). */
async function changedSince(config, fetcher, base, head) {
  const r = await request(config, fetcher, `compare/${base}...${head}`, { token: config.writeToken });
  if (!r.ok) return null;
  const body = await r.json();
  if (body.status !== 'ahead' || !Array.isArray(body.files) || body.files.length >= COMPARE_MAX) return null;
  return [...new Set(body.files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)))];
}

/**
 * Non-force ref update from `head` to `target`. Returns null when it landed, or the branch's new head
 * when another writer moved it first. A lost answer is resolved by re-reading the branch.
 */
async function moveBranch(config, fetcher, head, target, conflict) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await mutate(config, fetcher, `git/refs/heads/${config.branch}`, 'PATCH', { sha: target, force: false });
      return null;
    } catch (e) {
      if (e.code !== 'WRITE_CONFLICT' && e.code !== 'WRITE_OUTCOME_UNKNOWN') throw e;
      const now = await branchHead(config, fetcher);
      if (now === target) return null;
      if (now !== head) return now;
      if (e.code === 'WRITE_CONFLICT') fail(conflict, 'GitHub refused the branch update although the branch did not move. Nothing changed; prepare again.');
    }
  }
  fail('WRITE_OUTCOME_UNKNOWN', 'GitHub did not answer the branch update twice; the branch is unchanged. Try again shortly.', undefined, { retryable: true });
}
