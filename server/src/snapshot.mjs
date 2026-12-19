import { fail } from './errors.mjs';
import { limiter, readFailure, request } from './github.mjs';

const MAX_REQUESTS = 85;
const MAX_BYTES = 12_000_000;
const SHA = /^[a-f0-9]{40}$/;

// Files at a commit never change, so their decoded text is shared across requests in one
// isolate: keyed by credential digest, commit and path, bounded to CACHE_LIMIT bytes.
const CACHE_LIMIT = 8_000_000;
const caches = new WeakMap();
function cacheFor(fetcher) {
  let c = caches.get(fetcher);
  if (!c) caches.set(fetcher, (c = { entries: new Map(), bytes: 0 }));
  return c;
}
function remember(cache, key, source) {
  const size = source.text.length;
  if (size > CACHE_LIMIT) return;
  while (cache.bytes + size > CACHE_LIMIT && cache.entries.size) {
    const [oldest, entry] = cache.entries.entries().next().value;
    cache.bytes -= entry.text.length;
    cache.entries.delete(oldest);
  }
  cache.entries.set(key, source);
  cache.bytes += size;
}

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
    this.inflight = new Map();
    this.requests = 0;
    this.bytes = 0;
    this.limit = limiter(4);
    this.cache = cacheFor(fetcher);
  }

  async api(path) {
    if (++this.requests > MAX_REQUESTS) fail('RETRIEVAL_BUDGET', 'Read budget exceeded; narrow the question.');
    const r = await this.limit(() => request(this.config, this.fetcher, path, { userAgent: 'Storyweave-MCP-ReadOnly' }));
    if (r.status === 404) fail('SOURCE_MISSING', 'Required GitHub source is missing or inaccessible.');
    if (!r.ok) throw readFailure(r.status);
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
    if (this.inflight.has(path)) return this.inflight.get(path);
    const work = this.load(path);
    this.inflight.set(path, work);
    try {
      return await work;
    } finally {
      this.inflight.delete(path);
    }
  }

  async load(path) {
    this.credential ??= await sha256(`${this.config.repo}\0${this.config.token}`);
    const key = `${this.credential}\0${this.sha}\0${path}`;
    const cached = this.cache.entries.get(key);
    if (cached) {
      this.sources.set(path, cached);
      return cached;
    }
    const r = await this.api(`contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${this.sha}`).catch((e) => {
      if (e.code === 'SOURCE_MISSING') fail('SOURCE_MISSING', `Required GitHub source is missing or inaccessible: ${path}`);
      throw e;
    });
    if (r.type !== 'file') fail('SOURCE_UNREADABLE', `${path} is not a file.`);
    let content = r.encoding === 'base64' ? r.content : null;
    if (!content && SHA.test(r.sha ?? '')) {
      // Files over 1 MB come back without inline content; the blob API serves up to 100 MB.
      const blob = await this.api(`git/blobs/${r.sha}`);
      if (blob.encoding === 'base64') content = blob.content;
    }
    if (!content) fail('SOURCE_UNREADABLE', `Required file ${path} is empty or unreadable.`);
    let text;
    try {
      const bytes = Uint8Array.from(atob(content.replace(/\s/g, '')), (c) => c.charCodeAt(0));
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      fail('SOURCE_UNREADABLE', `Invalid encoding in ${path}.`);
    }
    if (!text.trim()) fail('SOURCE_EMPTY', `Empty authority: ${path}`);
    const source = { path, grounding_sha: this.sha, git_blob_sha: r.sha, sha256: await sha256(text), text };
    this.sources.set(path, source);
    remember(this.cache, key, source);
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
    const blobs = r.tree.filter((x) => x.type === 'blob');
    this.blobShas = new Map(blobs.map((x) => [x.path, x.sha]));
    this.paths = blobs.map((x) => x.path);
    return this.paths;
  }

  /** What was read, without file text: path, pinned sha, blob sha, content hash. */
  provenance() {
    return [...this.sources.values()].sort((a, b) => a.path.localeCompare(b.path)).map(({ text, ...p }) => p);
  }
}
