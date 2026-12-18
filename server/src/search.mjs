import { openCanon } from './scene.mjs';
import { loadMode } from './mode.mjs';

const STOP = new Set('the and for with that this from have was were are not but you your his her they them their will would there what when who how why into out over then than also just about'.split(' '));
const AUTHORITY = [
  [/^0?1_/, 'character_bible'], [/^02_/, 'stat_sheet'], [/^03_/, 'relationship_map'], [/^04_/, 'timeline'],
  [/^05_/, 'open_threads'], [/^06_/, 'resolved_threads'], [/^07/, 'rules'], [/^08_/, 'retcons'],
  [/^09_/, 'open_questions'], [/^10_/, 'glossary'], [/^11_/, 'ledger'], [/^00_/, 'current_state'],
];
const SKIP = /(^|\/)(transcripts|transcript_archive|ledger_archive|state_archive|registry|inbox)\//;
const MAX_FILES = 40;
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
  const files = (await snapshot.tree()).filter((p) => p.startsWith(prefix) && p.endsWith('.md') && !SKIP.test(p.slice(prefix.length - 1)));
  const plotPath = `${prefix}${PLOT_POINTS}`;
  const chapterPrefix = `${prefix}${await chapterDir(snapshot, files, prefix)}/`;
  const core = files
    .filter((p) => !p.startsWith(chapterPrefix) && p !== plotPath && p.slice(prefix.length).split('/').length <= 2)
    .slice(0, MAX_FILES);
  const chapters = newestChapters(files.filter((p) => p.startsWith(chapterPrefix)), chapterPrefix);
  const candidates = [...core, ...chapters];
  const sources = await Promise.all(candidates.map((p) => snapshot.optional(p)));
  const results = [];
  for (const source of sources.filter(Boolean)) {
    for (const w of windows(source.text, qt, 3)) {
      results.push({ path: source.path, authority: authorityOf(source.path, chapterPrefix), grounding_sha: source.grounding_sha, git_blob_sha: source.git_blob_sha, sha256: source.sha256, ...w });
    }
  }
  // Only present when the canon has a plot point file, so other canons' output is unchanged.
  const excluded = files.includes(plotPath) ? { excluded: [{ path: plotPath, authority: 'plot_points', reason: PLOT_POINTS_REASON }] } : {};
  // On equal scores, low-authority chapter prose ranks after canon files.
  const low = (r) => (r.authority === 'chapter' ? 1 : 0);
  results.sort((a, b) => b.retrieval_score - a.retrieval_score || low(a) - low(b) || a.path.localeCompare(b.path));
  const limit = args.limit ?? 5;
  return {
    status: results.length ? 'OK' : 'NO_MATCH',
    canon: canon.id,
    grounding_sha: snapshot.sha,
    query_tokens: qt,
    searched_files: candidates.length,
    results: results.slice(0, limit),
    note: results.length
      ? 'Lexical matches only: read the cited lines in context and never treat a missing match as proof a fact does not exist.'
      : 'No lexical match. Try alternate names or keywords; absence here does not prove the fact is not canon.',
    ...excluded,
    provenance: snapshot.provenance(),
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
