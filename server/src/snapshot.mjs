import { fail } from './errors.mjs';

const MAX_REQUESTS = 85;
const MAX_BYTES = 12_000_000;
const SHA = /^[a-f0-9]{40}$/;

export async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Every read in one Snapshot is pinned to a single commit of the canonical branch, so a session
 * never mixes revisions. Read-only: GET requests to the GitHub REST API, nothing is cached on disk.
 */
export class Snapshot {
  constructor(config, fetcher, sha) {
    this.config = config;
    this.fetcher = fetcher;
    this.sha = sha;
    this.sources = new Map();
    this.requests = 0;
    this.bytes = 0;
  }

  async api(path) {
    if (++this.requests > MAX_REQUESTS) fail('RETRIEVAL_BUDGET', 'Read budget exceeded; narrow the question.');
    const fetcher = this.fetcher; // detach: Workers fetch rejects a foreign `this`
    const r = await fetcher(`https://api.github.com/repos/${this.config.repo}/${path}`, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Storyweave-MCP-ReadOnly',
      },
    });
    if (r.status === 404) fail('SOURCE_MISSING', 'Required GitHub source is missing or inaccessible.');
    if (!r.ok) {
      const code = r.status === 401 ? 'GITHUB_AUTH_FAILED' : r.status === 403 || r.status === 429 ? 'GITHUB_ACCESS_OR_RATE_LIMIT' : 'GITHUB_UNAVAILABLE';
      fail(code, `GitHub read failed (${r.status}). No cached canon substituted.`);
    }
    const raw = await r.text();
    this.bytes += raw.length;
    if (this.bytes > MAX_BYTES) fail('RETRIEVAL_BUDGET', 'Response budget exceeded.');
    try {
      return JSON.parse(raw);
    } catch {
      fail('GITHUB_INVALID_RESPONSE', 'GitHub returned unreadable JSON.');
    }
  }

  /** Resolve the branch head (or verify a caller-supplied pin is on its ancestry) and pin to it. */
  static async open(config, fetcher = fetch, pinnedSha) {
    const s = new Snapshot(config, fetcher, null);
    const head = await s.api(`commits/${encodeURIComponent(config.branch)}`);
    if (!SHA.test(head?.sha ?? '')) fail('SHA_INVALID', 'Cannot resolve the live canonical branch.');
    s.sha = head.sha;
    if (pinnedSha) {
      if (!SHA.test(pinnedSha)) fail('SHA_INVALID', 'A full commit SHA is required.');
      if (pinnedSha !== head.sha) {
        const c = await s.api(`compare/${pinnedSha}...${head.sha}`);
        if (!['ahead', 'identical'].includes(c.status)) fail('SHA_NOT_ON_BRANCH', 'Requested pin is not verified branch ancestry.');
      }
      s.sha = pinnedSha;
    }
    return s;
  }

  async read(path) {
    if (typeof path !== 'string' || !/^[A-Za-z0-9_./ -]+$/.test(path) || path.startsWith('/') || path.split('/').some((x) => !x || x === '.' || x === '..')) {
      fail('PATH_INVALID', 'Unsafe source path.');
    }
    if (this.sources.has(path)) return this.sources.get(path);
    const r = await this.api(`contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${this.sha}`).catch((e) => {
      if (e.code === 'SOURCE_MISSING') fail('SOURCE_MISSING', `Required GitHub source is missing or inaccessible: ${path}`);
      throw e;
    });
    if (r.type !== 'file' || r.encoding !== 'base64' || !r.content) fail('SOURCE_UNREADABLE', `Required file ${path} is empty, too large, or unreadable.`);
    let text;
    try {
      const bytes = Uint8Array.from(atob(r.content.replace(/\s/g, '')), (c) => c.charCodeAt(0));
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      fail('SOURCE_UNREADABLE', `Invalid encoding in ${path}.`);
    }
    if (!text.trim()) fail('SOURCE_EMPTY', `Empty authority: ${path}`);
    const source = { path, grounding_sha: this.sha, git_blob_sha: r.sha, sha256: await sha256(text), text };
    this.sources.set(path, source);
    return source;
  }

  async optional(path) {
    try {
      return await this.read(path);
    } catch (e) {
      if (e.code === 'SOURCE_MISSING') return null;
      throw e;
    }
  }

  /** Every blob path at the pinned commit. */
  async tree() {
    if (this.paths) return this.paths;
    const r = await this.api(`git/trees/${this.sha}?recursive=1`);
    if (r.truncated) fail('TREE_INCOMPLETE', 'GitHub tree is truncated; routing is unresolved.');
    this.paths = r.tree.filter((x) => x.type === 'blob').map((x) => x.path);
    return this.paths;
  }

  /** What was read, without file text: path, pinned sha, blob sha, content hash. */
  provenance() {
    return [...this.sources.values()].sort((a, b) => a.path.localeCompare(b.path)).map(({ text, ...p }) => p);
  }
}
