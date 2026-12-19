/**
 * Reader for the search index that control/tools/build_search_index.py writes to the
 * `search-index` branch. Story-neutral and dependency-free: shared by the Storyweave server
 * and (copied) the Pathweave plugin. It ranks chunks; callers decide which files are fresh
 * and re-open the winning lines at their own pinned commit, so returned text is always exact.
 *
 * tokenize() and bucketOf() mirror the Python builder exactly; both test suites pin the
 * same fixture, so a change to one without the other fails its tests.
 */
export const INDEX_BRANCH = 'search-index';
export const SCHEMA = 'storyweave-search-index/v1';

const STOP = new Set((
  'the and for with that this from have was were are not but you your his her they them their will would ' +
  'there what when who how why into out over then than also just about'
).split(' '));
const SKIP_DIRS = ['ledger_archive/', 'state_archive/', 'transcripts/inbox/', 'registry/'];
const SKIP_FILES = new Set(['13_PLOT_POINTS.md']);
const TRANSCRIPT_DIRS = ['transcripts/', 'transcript_archive/'];
const K1 = 1.2;
const B = 0.75;
const ALIAS_WEIGHT = 0.5;

/** Words in order, repeats kept. Mirror of tokenize() in build_search_index.py. */
export function tokenize(text) {
  const out = [];
  for (const raw of String(text).toLowerCase().replaceAll('’', "'").match(/[\p{L}\p{N}']+/gu) ?? []) {
    let word = raw.replace(/^'+|'+$/g, '');
    if (word.endsWith("'s")) word = word.slice(0, -2);
    if ([...word].length >= 3 && !STOP.has(word)) out.push(word);
  }
  return out;
}

/** FNV-1a 32 over UTF-8 bytes, mod the bucket count. */
export function bucketOf(word, buckets = 256) {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(word)) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h % buckets;
}

/** Same rule as the builder: which files under a canon folder belong in the index. `rel` is canon-relative. */
export function indexable(rel) {
  return rel.endsWith('.md') && !SKIP_DIRS.some((d) => rel.startsWith(d)) && !SKIP_FILES.has(rel.split('/').pop());
}
export function kindOf(rel) {
  if (TRANSCRIPT_DIRS.some((d) => rel.startsWith(d))) return 'transcript';
  if (rel.startsWith('character_sheets/')) return 'character_sheet';
  if (rel.startsWith('chapters/')) return 'chapter';
  return 'canon';
}

async function gunzipJson(base64) {
  const bytes = Uint8Array.from(atob(base64.replace(/\s/g, '')), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

// Parsed index files never change for a given index commit: shared across requests in one isolate.
const PARSED = new Map();
const PARSED_LIMIT = 48;
function keep(key, value) {
  PARSED.delete(key);
  PARSED.set(key, value);
  while (PARSED.size > PARSED_LIMIT) PARSED.delete(PARSED.keys().next().value);
}

/**
 * @param api      async (path) => parsed GitHub REST JSON for repos/<owner>/<repo>/<path>; throws
 *                 an error with code SOURCE_MISSING on 404.
 * @param credential a digest of the reading credential: cache entries never cross tokens.
 * @returns the index for this canon, or null when there is no index branch or no folder for it.
 */
export async function openIndex(api, canon, credential) {
  let ref;
  try {
    ref = await api(`git/ref/heads/${INDEX_BRANCH}`);
  } catch (e) {
    if (e.code === 'SOURCE_MISSING') return null;
    throw e;
  }
  const sha = ref?.object?.sha;
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) return null;
  const read = async (path) => {
    const key = `${credential}\0${sha}\0${path}`;
    if (PARSED.has(key)) return PARSED.get(key);
    const file = await api(`contents/${path}?ref=${sha}`);
    let content = file.encoding === 'base64' ? file.content : null;
    if (!content && /^[a-f0-9]{40}$/.test(file.sha ?? '')) {
      const blob = await api(`git/blobs/${file.sha}`); // over 1 MB
      content = blob.encoding === 'base64' ? blob.content : null;
    }
    if (!content) return null;
    const value = await gunzipJson(content);
    keep(key, value);
    return value;
  };
  let manifest;
  try {
    manifest = await read(`${encodeURIComponent(canon)}/manifest.json.gz`);
  } catch (e) {
    if (e.code === 'SOURCE_MISSING') return null;
    throw e;
  }
  if (manifest?.schema !== SCHEMA) return null;
  const firsts = manifest.files.map((f) => f[3]);
  return {
    sha,
    manifest,
    bucket: (n) => read(`${encodeURIComponent(canon)}/p/${String(n).padStart(3, '0')}.json.gz`).catch((e) => {
      if (e.code === 'SOURCE_MISSING') return {};
      throw e;
    }),
    /** Index of the file holding chunk `id` (chunks of a file are contiguous). */
    fileOf(id) {
      let lo = 0;
      let hi = firsts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (firsts[mid] <= id) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    },
  };
}

/** Query words with weights: the query's own words at 1, other names of a registered person or place at 0.5. */
export function queryTerms(query, aliases = []) {
  const own = tokenize(query);
  const terms = new Map(own.map((w) => [w, 1]));
  const padded = ` ${own.join(' ')} `;
  for (const group of aliases) {
    const forms = group.map((n) => tokenize(n));
    if (!forms.some((f) => f.length && padded.includes(` ${f.join(' ')} `))) continue;
    for (const f of forms) for (const w of f) if (!terms.has(w)) terms.set(w, ALIAS_WEIGHT);
  }
  return terms;
}

/**
 * BM25 over the index. Only chunks whose file passes `accept(path, blobSha, kind)` are scored.
 * @returns an object: hits (chunk, file, path, kind, score, start_line, next_start), terms, ignored, missing.
 *   next_start is the first line of the next chunk in the same file (null at end of file).
 */
export async function rank(index, query, { accept = () => true, limit = 20, perFile = 2, maxTerms = 12 } = {}) {
  const m = index.manifest;
  const terms = queryTerms(query, m.aliases);
  const common = new Set(m.common);
  const ignored = [...terms.keys()].filter((w) => common.has(w));
  for (const w of ignored) terms.delete(w);
  // Each word costs one bucket read: a long question keeps its own first words, then alias words.
  for (const w of [...terms.keys()].slice(maxTerms)) terms.delete(w);
  const total = m.starts.length;
  const loaded = new Map();
  await Promise.all([...new Set([...terms.keys()].map((w) => bucketOf(w, m.buckets)))].map(async (n) => loaded.set(n, await index.bucket(n))));
  const scores = new Map();
  const missing = [];
  const allowed = new Map();
  for (const [word, weight] of terms) {
    const flat = loaded.get(bucketOf(word, m.buckets))?.[word];
    if (!flat) {
      missing.push(word);
      continue;
    }
    const df = flat.length / 2;
    const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
    let id = 0;
    for (let i = 0; i < flat.length; i += 2) {
      id += flat[i];
      const tf = flat[i + 1];
      const file = index.fileOf(id);
      if (!allowed.has(file)) {
        const [path, blob, kind] = m.files[file];
        allowed.set(file, accept(path, blob, kind));
      }
      if (!allowed.get(file)) continue;
      const dl = m.lengths[id];
      scores.set(id, (scores.get(id) ?? 0) + weight * idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * dl / (m.avgdl || 1))));
    }
  }
  const ranked = [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const hits = [];
  const perFileCount = new Map();
  for (const [chunk, score] of ranked) {
    const file = index.fileOf(chunk);
    const n = perFileCount.get(file) ?? 0;
    if (n >= perFile) continue;
    perFileCount.set(file, n + 1);
    const [path, , kind] = m.files[file];
    const nextFirst = m.files[file + 1]?.[3] ?? total;
    hits.push({ chunk, file, path, kind, score: Math.round(score * 1000) / 1000, start_line: m.starts[chunk], next_start: chunk + 1 < nextFirst ? m.starts[chunk + 1] : null });
    if (hits.length >= limit) break;
  }
  return { hits, terms: [...terms.keys()], ignored, missing };
}
