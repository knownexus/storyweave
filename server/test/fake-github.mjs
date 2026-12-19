/** In-memory GitHub REST API for the endpoints the server reads. */
export const SHA_A = 'a'.repeat(40);
export const SHA_B = 'b'.repeat(40);

import { createHash } from 'node:crypto';

export function fakeGithub(files, { head = SHA_A, compare = 'ahead', repo = 'o/n', branch = 'main', deny, index } = {}) {
  const calls = [];
  const puts = { written: [], deny };
  // history: commits made by "other writers" (intervene), so compare can list what they changed.
  // interveneOnRef: a queue of {path: text|null} changes another writer lands just before each ref update.
  const git = { blobs: new Map(), trees: new Map(), commits: new Map(), refUpdates: [], advanceOnRef: false, denyWrite: 0, history: [], interveneOnRef: [] };
  // Git's own blob id, so tree SHAs match the search index builder's.
  const blobSha = (t) => createHash('sha1').update(`blob ${Buffer.byteLength(t)}\0`).update(t).digest('hex');
  const fetcher = async (url, init = {}) => {
    calls.push({ url, init });
    const path = url.replace(`https://api.github.com/repos/${repo}/`, '');
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status });
    if (url.startsWith('https://api.github.com/repos/') && !url.includes(`/repos/${repo}/`)) return reply({}, 404);
    if (path === `commits/${branch}`) return reply({ sha: head });
    if (path.startsWith('compare/')) {
      const [from, to] = path.slice('compare/'.length).split('...');
      if (from === to) return reply({ status: 'identical', files: [] });
      if (git.compareUnknown) return reply({ status: 'diverged' });
      const changed = new Set();
      let at = from;
      for (const h of git.history) if (h.from === at) { h.paths.forEach((x) => changed.add(x)); at = h.to; }
      if (at !== to) return reply({ status: compare });
      return reply({ status: 'ahead', files: [...changed].map((filename) => ({ filename, status: 'modified' })) });
    }
    if (path === `git/ref/heads/${branch}`) return reply({ object: { sha: head } });
    if (path.startsWith('commits?path=')) {
      const file = decodeURIComponent(path.slice('commits?path='.length).split('&')[0]);
      return reply(file in files ? [{ sha: 'c'.repeat(40) }] : []);
    }
    if (path === 'git/ref/heads/search-index') return index ? reply({ object: { sha: index.sha } }) : reply({ message: 'Not Found' }, 404);
    if (index && path.startsWith('contents/') && path.endsWith(`?ref=${index.sha}`)) {
      const file = decodeURIComponent(path.slice('contents/'.length).split('?')[0]);
      if (!(file in index.files)) return reply({ message: 'Not Found' }, 404);
      return reply({ type: 'file', encoding: 'base64', content: index.files[file].toString('base64'), sha: createHash('sha1').update(index.files[file]).digest('hex') });
    }
    if (path.startsWith('git/trees/')) return reply({ truncated: false, tree: Object.keys(files).map((p) => ({ path: p, type: 'blob', sha: blobSha(files[p]) })) });
    if (path.startsWith('contents/')) {
      const file = decodeURIComponent(path.slice('contents/'.length).split('?')[0]);
      if (!(file in files)) return reply({ message: 'Not Found' }, 404);
      return reply({ type: 'file', encoding: 'base64', content: Buffer.from(files[file]).toString('base64'), sha: blobSha(files[file]) });
    }
    return reply({}, 404);
  };
  const base = fetcher;
  const withPut = async (url, init = {}) => {
    const gpath = url.replace(`https://api.github.com/repos/${repo}/`, '');
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (init.method === 'GET' && gpath.startsWith('git/commits/')) {
      const c = git.commits.get(gpath.slice(12));
      return c ? json(c) : json({ sha: gpath.slice(12), tree: { sha: 'tree-' + gpath.slice(12) }, parents: [] });
    }
    if (init.method === 'POST' && gpath.startsWith('git/')) {
      calls.push({ url, init });
      if (git.denyWrite) return json({}, git.denyWrite);
      const body = JSON.parse(init.body);
      const id = createHash('sha1').update(gpath + init.body + git.commits.size + git.blobs.size).digest('hex');
      if (gpath === 'git/blobs') { git.blobs.set(id, Buffer.from(body.content, 'base64').toString('utf8')); return json({ sha: id }, 201); }
      if (gpath === 'git/trees') { git.trees.set(id, body.tree); return json({ sha: id }, 201); }
      if (gpath === 'git/commits') { git.commits.set(id, { sha: id, message: body.message, parents: body.parents, tree: { sha: body.tree } }); return json({ sha: id }, 201); }
    }
    if (init.method === 'PATCH' && gpath === `git/refs/heads/${branch}`) {
      calls.push({ url, init });
      const body = JSON.parse(init.body);
      if (git.advanceOnRef) return json({ message: 'Update is not a fast forward' }, 422);
      if (git.interveneOnRef.length) intervene(git.interveneOnRef.shift());
      const commit = git.commits.get(body.sha);
      if (commit.parents[0] !== head) return json({ message: 'Update is not a fast forward' }, 422);
      for (const e of git.trees.get(commit.tree.sha)) files[e.path] = git.blobs.get(e.sha);
      git.refUpdates.push({ sha: body.sha, force: body.force, auth: init.headers.Authorization, message: commit.message, parents: commit.parents, paths: git.trees.get(commit.tree.sha).map((e) => e.path) });
      head = body.sha;
      return json({ ref: 'refs/heads/main' });
    }
    if (init.method !== 'PUT') return base(url, init);
    calls.push({ url, init });
    const file = decodeURIComponent(url.replace(`https://api.github.com/repos/${repo}/contents/`, ''));
    if (puts.deny) return new Response('{}', { status: puts.deny });
    if (file in files) return new Response('{"message":"sha wasn\'t supplied"}', { status: 422 });
    const body = JSON.parse(init.body);
    files[file] = Buffer.from(body.content, 'base64').toString('utf8');
    puts.written.push({ file, message: body.message, branch: body.branch, auth: init.headers.Authorization });
    return new Response(JSON.stringify({ commit: { sha: 'c'.repeat(40) }, content: { sha: 'blobnew' } }), { status: 201 });
  };
  // A real commit gets a new SHA; tests that edit `files` between calls advance the head too.
  let advances = 0;
  const advance = () => (head = createHash('sha1').update(`advance-${++advances}`).digest('hex'));
  /** Another writer commits `changes` ({path: text, or null to delete}) on top of the branch. */
  function intervene(changes) {
    const from = head;
    for (const [p, text] of Object.entries(changes)) { if (text === null) delete files[p]; else files[p] = text; }
    git.history.push({ from, to: advance(), paths: Object.keys(changes) });
  }
  return { fetcher: withPut, calls, puts, files, git, advance, intervene, get head() { return head; } };
}

export const REGISTRY = 'primary: MAIN\nbranches:\n  OLD:\n    path: canons/OLD\n    prefix: OL\n    status: legacy_frozen\n  MAIN:\n    path: canons/MAIN\n    prefix: MN   # short id\n    transcript:\n      capture_manifest: canons/MAIN/transcripts/live/manifest.yaml\n      capture_root: canons/MAIN/transcripts/live/captures\n';

export const STATE = `# MAIN — 00_CURRENT_STATE

**BRANCH GUARD:** MAIN persistent canon only.

**Current checkpoint:** \`MN-CP-20260101-001\` — the kitchen
**Saved endpoint:** \`TX-MN-20260101-001\` msg 0007
**Last complete safe-canon sync:** \`MN-SYNC-20260101-001\`

**Location:** Lighthouse Kitchen.

**Time:** Year 3, Day 4, 09:30

**Present:** Ada Vale and Bram.
`;

export const LEDGER = `# MAIN — 11_LIVE_SESSION_LEDGER

## MN-CP-20260101-001 — kitchen
**Status:** PENDING

- Ada repaired the lamp.

## MN-SYNC-20260101-001 — first sync
**Status:** MERGED
`;

export const CAP1 = `# Storyweave Live Transcript Capture

schema: storyweave-live-capture/v2
canon: MAIN
capture_id: CAP-MN-20260101-000001
captured_at: 2026-01-01T12:00:00Z
source: exact-visible-chat-tail

## Exact visible messages

### USER

hello there

### ASSISTANT

Hi, welcome in.

### USER

second

### ASSISTANT

reply two
`;

export const FILES = {
  'canons/MAIN/transcripts/live/captures/CAP-MN-20260101-000001.md': CAP1,
  'canons/MAIN/transcripts/live/manifest.yaml': 'schema: storyweave-live-capture-manifest/v2\ncanon: MAIN\nnext_sequence: 2\n',
  'control/branch_registry.yaml': REGISTRY,
  'canons/MAIN/00_CURRENT_STATE.md': STATE,
  'canons/MAIN/11_LIVE_SESSION_LEDGER.md': LEDGER,
  'canons/MAIN/07_Rules_and_System_Mechanics.md': '# Rules\n\nThe lamp must be lit at dusk by the keeper.\n',
  'canons/MAIN/07a_Communication_and_Knowledge_Invariants.md': '# Invariants\n\nRelationship is not knowledge.\n',
  'canons/MAIN/01_Character_Bible.md': '# Bible\n\n## CHR-ada\n\nAda Vale is the keeper\'s daughter and mends lamps with brass wire.\n\n## CHR-bram\n\nBram is a travelling tinker who distrusts lighthouses.\n',
  'canons/MAIN/registry/registry.json': JSON.stringify({ scene: { checkpoint: 'MN-CP-20260101-001', location_id: 'LOC-kitchen', present: ['CHR-ada', 'CHR-bram'], endpoint: 'TX-MN-20260101-001#0007' } }),
  'canons/MAIN/transcripts/sessions/x/shard.md': '# secret transcript text about brass wire lamps\n',
  'canons/OLD/00_CURRENT_STATE.md': '# old\n',
};
