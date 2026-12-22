import { openCanon } from './scene.mjs';
import { loadMode } from './mode.mjs';
import { indexable, kindOf, openIndex, rank } from './searchindex.mjs';
import { sha256 } from './snapshot.mjs';

const STOP = new Set('the and for with that this from have was were are not but you your his her they them their will would there what when who how why into out over then than also just about'.split(' '));
const AUTHORITY = [
  [/^0?1_/, 'character_bible'], [/^02_/, 'stat_sheet'], [/^03_/, 'relationship_map'], [/^04_/, 'timeline'],
  [/^05_/, 'open_threads'], [/^06_/, 'resolved_threads'], [/^07/, 'rules'], [/^08_/, 'retcons'],
  [/^09_/, 'open_questions'], [/^10_/, 'glossary'], [/^11_/, 'ledger'], [/^00_/, 'current_state'],
];
const SKIP = /(^|\/)(transcripts|transcript_archive|ledger_archive|state_archive|registry|inbox)\//;
// Guided chapters are searched separately from core canon: only the newest few, so they never crowd it out.
const MAX_CHAPTER_FILES = 10;
const DEFAULT_CHAPTER_DIR = 'chapters';
const PLOT_POINTS = '13_PLOT_POINTS.md';
const CHAPTER_NAME = /^(\d+)_[^/]*?(?:\.r(\d+))?\.md$/;
const PLOT_POINTS_REASON = 'Plot points are the owner\'s intentions for future chapters, not established fact: never cite them as canon evidence. Read them with list_plot_points.';

export function tokens(text) {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}']{3,}/gu) ?? []).filter((t) => !STOP.has(t)))];
}

/** chapterPrefix: the canon's chapter directory with a trailing slash; without it any `/chapters/` directory counts. */
export function authorityOf(path, chapterPrefix) {
  const name = path.split('/').pop();
  if (chapterPrefix ? path.startsWith(chapterPrefix) : path.includes(`/${DEFAULT_CHAPTER_DIR}/`)) return 'chapter';
  if (name === PLOT_POINTS) return 'plot_points';
  if (path.includes('/character_sheets/')) return 'character_sheet';
  return AUTHORITY.find(([re]) => re.test(name))?.[1] ?? 'reference';
}

/** Non-overlapping line windows ranked by how many distinct query tokens each line contains. */
export function windows(text, queryTokens, limit) {
  const lines = text.split('\n');
  const min = Math.min(3, queryTokens.length) || 1;
  const ranked = [];
  lines.forEach((line, i) => {
    const have = new Set(tokens(line));
    const n = queryTokens.filter((t) => have.has(t)).length;
    if (n >= min) ranked.push({ i, n });
  });
  ranked.sort((a, b) => b.n - a.n || a.i - b.i);
  const picked = [];
  for (const hit of ranked) {
    if (picked.some((p) => Math.abs(p.i - hit.i) < 8)) continue;
    picked.push(hit);
    if (picked.length === limit) break;
  }
  return picked.map((h) => {
    const start = Math.max(0, h.i - 3);
    const end = Math.min(lines.length, h.i + 6);
    return { start_line: start + 1, end_line: end, retrieval_score: h.n, text: lines.slice(start, end).join('\n') };
  });
}

export async function continuityLookup(config, fetcher, args) {
  const { snapshot, canon } = await openCanon(config, fetcher, args);
  const qt = tokens(args.query);
  if (!qt.length) return { status: 'UNRESOLVED', code: 'QUERY_TOO_VAGUE', message: 'The query has no searchable words.' };
  const prefix = `${canon.path}/`;
  const tree = (await snapshot.tree()).filter((p) => p.startsWith(prefix));
  const files = tree.filter((p) => p.endsWith('.md') && !SKIP.test(p.slice(prefix.length - 1)));
  const plotPath = `${prefix}${PLOT_POINTS}`;
  const chapterPrefix = `${prefix}${await chapterDir(snapshot, files, prefix)}/`;
  const scope = args.scope ?? 'all';
  const limit = args.limit ?? 5;
  let index = null;
  let unavailable = null;
  try {
    index = await openIndex((p) => snapshot.api(p), canon.id, await sha256(`${config.repo}\0${config.token}`));
  } catch (e) {
    if (!e.retryable && e.code !== 'GITHUB_INVALID_RESPONSE') throw e;
    unavailable = e.code; // the index is an accelerator: a failed index read falls back to the scan
  }
  const found = index
    ? await indexedSearch(snapshot, canon, index, { qt, query: args.query, scope, limit, tree, prefix, chapterPrefix })
    : await scanSearch(snapshot, { qt, scope, limit, files, prefix, plotPath, chapterPrefix, reason: unavailable ? 'unavailable' : 'absent' });
  // Only present when the canon has a plot point file, so other canons' output is unchanged.
  const excluded = files.includes(plotPath) ? { excluded: [{ path: plotPath, authority: 'plot_points', reason: PLOT_POINTS_REASON }] } : {};
  const any = found.results.length || found.transcript_evidence?.length;
  return {
    status: any ? 'OK' : 'NO_MATCH',
    canon: canon.id,
    grounding_sha: snapshot.sha,
    query_tokens: found.query_tokens ?? qt,
    scope,
    searched_files: found.searched_files,
    results: found.results,
    ...(found.transcript_evidence ? { transcript_evidence: found.transcript_evidence } : {}),
    index: found.index,
    ...(found.ignored?.length ? { ignored_common_words: found.ignored } : {}),
    note: any
      ? 'Matches ranked by word overlap: read the cited lines in context and never treat a missing match as proof a fact does not exist.'
      : 'No match. Try alternate names or keywords; absence here does not prove the fact is not canon.',
    ...(found.transcript_evidence ? { transcript_note: TRANSCRIPT_NOTE } : {}),
    ...excluded,
    provenance: snapshot.provenance(),
  };
}

const TRANSCRIPT_NOTE = 'transcript_evidence is what was said in a session: not proof of who knows it, and not canon until synced. Canon results outrank it. Hits with authority scene_index are summaries: open their Package and message numbers with read_transcript before relying on or quoting them.';
const transcriptAuthority = (path) => (path.includes('/transcripts/scenes/') ? 'scene_index' : 'transcript_evidence');
const LIVE_CANON_MAX = 15;
const LIVE_TRANSCRIPT_MAX = 6;
const SCAN_MAX = 40;
const TEXT_MAX = 3000;

/** Order files for a bounded live scan: top-level canon files, then character sheets, then the rest. */
function scanOrder(prefix) {
  const rank = (p) => { const rel = p.slice(prefix.length); return !rel.includes('/') ? 0 : rel.startsWith('character_sheets/') ? 1 : 2; };
  return (a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
}

function liveHits(sources, qt, authority, per = 2) {
  const out = [];
  for (const source of sources.filter(Boolean)) {
    for (const w of windows(source.text, qt, per)) {
      out.push({ path: source.path, authority: authority(source.path), grounding_sha: source.grounding_sha, git_blob_sha: source.git_blob_sha, sha256: source.sha256, ...w, retrieval: 'live' });
    }
  }
  return out;
}

async function indexedSearch(snapshot, canon, index, { qt, query, scope, limit, tree, prefix, chapterPrefix }) {
  const m = index.manifest;
  const blobs = snapshot.blobShas;
  const indexed = new Map(m.files.map((f) => [f[0], f[1]]));
  const wantCanon = scope !== 'transcripts';
  const wantTranscripts = scope !== 'canon';
  const accept = (path, blob, kind) => blobs.get(path) === blob && (kind === 'transcript' ? wantTranscripts : wantCanon);
  const ranked = await rank(index, query, { accept, limit: limit * 4 });
  const authority = (p) => authorityOf(p, chapterPrefix);

  // Files added or changed since the index was built: scanned live, newest transcripts first, within a budget.
  const changed = tree.filter((p) => indexable(p.slice(prefix.length)) && indexed.get(p) !== blobs.get(p));
  const isTranscript = (p) => kindOf(p.slice(prefix.length)) === 'transcript';
  const liveCanon = wantCanon ? changed.filter((p) => !isTranscript(p)).sort(scanOrder(prefix)) : [];
  const liveTx = wantTranscripts ? changed.filter(isTranscript).sort().reverse() : [];
  const scanCanon = liveCanon.slice(0, LIVE_CANON_MAX);
  const scanTx = liveTx.slice(0, LIVE_TRANSCRIPT_MAX);
  const notSearched = [...liveCanon.slice(LIVE_CANON_MAX), ...liveTx.slice(LIVE_TRANSCRIPT_MAX)];

  const pick = (kindTest) => ranked.hits.filter((h) => kindTest(h.kind === 'transcript')).slice(0, limit);
  const canonHits = wantCanon ? pick((t) => !t) : [];
  const txHits = wantTranscripts ? pick((t) => t) : [];
  const [canonSources, txSources, liveCanonSources, liveTxSources] = await Promise.all([
    Promise.all(canonHits.map((h) => snapshot.read(h.path))),
    Promise.all(txHits.map((h) => snapshot.read(h.path))),
    Promise.all(scanCanon.map((p) => snapshot.optional(p))),
    Promise.all(scanTx.map((p) => snapshot.optional(p))),
  ]);
  const reopen = (h, source, label) => {
    const lines = source.text.split('\n');
    let end = h.next_start ? h.next_start - 1 : lines.length;
    while (end > h.start_line && !lines[end - 1].trim()) end--;
    let text = lines.slice(h.start_line - 1, end).join('\n');
    const truncated = text.length > TEXT_MAX;
    if (truncated) text = text.slice(0, TEXT_MAX);
    return { path: source.path, authority: label ?? authority(source.path), grounding_sha: source.grounding_sha, git_blob_sha: source.git_blob_sha, sha256: source.sha256, start_line: h.start_line, end_line: end, retrieval_score: h.score, retrieval: 'index', text, ...(truncated ? { truncated: true } : {}) };
  };
  // A live window's score is its share of the query words, scaled to the best indexed score so both lists merge.
  const merge = (fromIndex, live) => {
    const top = fromIndex[0]?.retrieval_score || 1;
    for (const r of live) r.retrieval_score = Math.round((r.retrieval_score / qt.length) * top * 1000) / 1000;
    return [...fromIndex, ...live].sort((a, b) => b.retrieval_score - a.retrieval_score || a.path.localeCompare(b.path)).slice(0, limit);
  };
  const results = merge(canonHits.map((h, i) => reopen(h, canonSources[i])), liveHits(liveCanonSources, qt, authority));
  const transcript = wantTranscripts
    ? merge(txHits.map((h, i) => reopen(h, txSources[i], transcriptAuthority(h.path))), liveHits(liveTxSources, qt, transcriptAuthority))
    : null;
  return {
    query_tokens: ranked.terms,
    ignored: ranked.ignored,
    searched_files: m.files.length - changed.filter((p) => indexed.has(p)).length + scanCanon.length + scanTx.length,
    results: wantCanon ? results : [],
    ...(transcript ? { transcript_evidence: transcript } : {}),
    index: {
      status: changed.length ? 'partial' : 'fresh',
      built_from: m.source_commit,
      indexed_files: m.files.length,
      changed_since_index: changed.length,
      scanned_live: scanCanon.length + scanTx.length,
      ...(notSearched.length ? { not_searched: { count: notSearched.length, paths: notSearched.slice(0, 10) } } : {}),
    },
  };
}

/** No index (or it could not be read): scan core files and the newest chapters live. Transcripts are not searched. */
async function scanSearch(snapshot, { qt, scope, limit, files, prefix, plotPath, chapterPrefix, reason }) {
  const core = files.filter((p) => !p.startsWith(chapterPrefix) && p !== plotPath).sort(scanOrder(prefix));
  const chapters = newestChapters(files.filter((p) => p.startsWith(chapterPrefix)), chapterPrefix);
  const candidates = scope === 'transcripts' ? [] : [...core.slice(0, SCAN_MAX), ...chapters];
  const notSearched = scope === 'transcripts' ? [] : core.slice(SCAN_MAX);
  const sources = await Promise.all(candidates.map((p) => snapshot.optional(p)));
  const results = liveHits(sources, qt, (p) => authorityOf(p, chapterPrefix), 3).map(({ retrieval, ...r }) => r);
  // On equal scores, low-authority chapter prose ranks after canon files.
  const low = (r) => (r.authority === 'chapter' ? 1 : 0);
  results.sort((a, b) => b.retrieval_score - a.retrieval_score || low(a) - low(b) || a.path.localeCompare(b.path));
  return {
    searched_files: candidates.length,
    results: results.slice(0, limit),
    index: {
      status: reason,
      message: `No search index was ${reason === 'absent' ? 'found' : 'readable'}: searched ${candidates.length} canon files live; transcripts were not searched.`,
      ...(notSearched.length ? { not_searched: { count: notSearched.length, paths: notSearched.slice(0, 10) } } : {}),
    },
  };
}

/**
 * The canon's chapter directory: guided.chapter_dir when story.yaml says guided, else `chapters`.
 * story.yaml is read only when the canon has files a chapter tier could apply to (anything in a
 * subdirectory other than character_sheets/), so plain canons read exactly what they read before.
 */
async function chapterDir(snapshot, files, prefix) {
  const maybe = files.some((p) => { const rel = p.slice(prefix.length); return rel.includes('/') && !rel.startsWith('character_sheets/'); });
  if (!maybe) return DEFAULT_CHAPTER_DIR;
  try {
    const info = await loadMode(snapshot);
    return info.guided?.chapter_dir ?? DEFAULT_CHAPTER_DIR;
  } catch {
    return DEFAULT_CHAPTER_DIR; // an invalid story.yaml must not break a read-only lookup
  }
}

/** Newest chapter files first (highest chapter number, then highest revision), capped. */
function newestChapters(paths, chapterPrefix) {
  const key = (p) => {
    const m = CHAPTER_NAME.exec(p.slice(chapterPrefix.length).split('/').pop());
    return m ? [Number(m[1]), m[2] ? Number(m[2]) : 1] : [-1, 0];
  };
  return paths
    .map((p) => ({ p, k: key(p) }))
    .sort((a, b) => b.k[0] - a.k[0] || b.k[1] - a.k[1] || (a.p < b.p ? -1 : a.p > b.p ? 1 : 0))
    .slice(0, MAX_CHAPTER_FILES)
    .map((x) => x.p);
}
