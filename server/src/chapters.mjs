import { fail } from './errors.mjs';
import { openCanon } from './open.mjs';
import { loadMode, requireGuided } from './mode.mjs';
import { commitFiles } from './commit.mjs';
import { applyPlotPointOps, parsePlotPoints } from './plotpoints.mjs';

const CHAPTER = /^(\d+)_[^/]+?(?:\.r(\d+))?\.md$/;

export function chapterDirPath(canon, guided) {
  return `${canon.path}/${guided.chapter_dir}`;
}

/** What a save that had to be re-committed over other writers' commits reports. */
export function rebasedNote(done) {
  return done.rebased ? { rebased_over_commits: done.rebased, base_sha: done.base_sha, parent_sha: done.parent_sha } : {};
}

/** Saved chapter files (NN_slug.md = revision 1, NN_slug.rK.md = revision K) in a directory at the snapshot. */
export async function listChapters(snapshot, dir) {
  const prefix = `${dir}/`;
  const out = [];
  for (const path of await snapshot.tree()) {
    if (!path.startsWith(prefix)) continue;
    const m = CHAPTER.exec(path.slice(prefix.length));
    if (m) out.push({ number: Number(m[1]), path, revision: m[2] ? Number(m[2]) : 1 });
  }
  return out.sort((a, b) => a.number - b.number || a.revision - b.revision || a.path.localeCompare(b.path));
}

export function currentChapter(chapters) {
  return chapters.reduce((m, c) => Math.max(m, c.number), 0) + 1;
}

/** Highest-numbered chapter, latest revision; null if none. */
export function lastChapter(chapters) {
  const last = chapters.reduce((b, c) => (!b || c.number > b.number || (c.number === b.number && c.revision >= b.revision) ? c : b), null);
  return last ? { number: last.number, path: last.path } : null;
}

const invalid = (msg) => fail('CHAPTER_INVALID', msg);
const PP_ID = /^PP-\d{3,}$/;
const pad = (n) => String(n).padStart(2, '0');
// JSON strings are valid YAML double-quoted scalars, so quoting cannot break the front matter.
// JSON leaves U+007F-U+009F raw, and YAML readers reject (or treat U+0085 as a line break), so escape them.
const q = (s) => JSON.stringify(s).replace(/[\u007f-\u009f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** One line: control characters (C0, DEL, C1), newlines and runs of whitespace collapse to a single space. */
const oneLine = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim();

export function chapterSlug(title) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return slug || 'chapter';
}

/** Chapter prose, LF line endings; a `---` line or a `## ` heading would break front matter or ledger parsing. */
function chapterText(text) {
  const out = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!out) invalid('text is required.');
  for (const line of out.split('\n')) {
    if (/^---\s*$/.test(line)) invalid('text must not contain a line that is only "---" (it would break the front matter). Use a scene break such as "* * *".');
    if (line.startsWith('## ')) invalid('text must not contain a line starting with "## " (it would break ledger parsing). Use "###" for headings inside a chapter.');
  }
  return out;
}

function idList(ids, what) {
  const list = [...new Set(ids ?? [])];
  for (const id of list) if (typeof id !== 'string' || !PP_ID.test(id)) invalid(`${what} must contain plot point IDs like PP-001.`);
  return list;
}

export function renderChapter(meta, text) {
  const list = (xs) => `[${xs.map(q).join(', ')}]`;
  return [
    '---',
    `chapter: ${meta.chapter}`,
    `title: ${q(meta.title)}`,
    `pov: ${list(meta.pov)}`,
    `plot_points_advanced: ${list(meta.plot_points_advanced)}`,
    `plot_points_resolved: ${list(meta.plot_points_resolved)}`,
    `saved_at: ${meta.saved_at}`,
    `revision: ${meta.revision}`,
    '---',
    '',
    `# Chapter ${meta.chapter} — ${meta.title}`,
    '',
    `${text}\n`,
  ].join('\n');
}

export async function saveChapter(config, fetcher, args) {
  const apply = args.apply === true;
  if (apply && !config.writesEnabled) fail('WRITES_DISABLED', 'Writes are off. Set STORYWEAVE_CHECKPOINT_WRITES=enabled on the server to allow saving chapters.');
  const title = oneLine(args.title);
  if (!title) invalid('title is required.');
  const text = chapterText(args.text);
  const advanced = idList(args.plot_points_advanced, 'plot_points_advanced');
  const resolved = idList(args.plot_points_resolved, 'plot_points_resolved');
  if (args.number !== undefined && (!Number.isInteger(args.number) || args.number < 1)) invalid('number must be a positive integer.');

  const { snapshot, canon } = await openCanon(config, fetcher, args);
  const info = await loadMode(snapshot);
  requireGuided(info, 'save_chapter');
  const dir = chapterDirPath(canon, info.guided);
  const chapters = await listChapters(snapshot, dir);
  const current = currentChapter(chapters);
  const number = args.number ?? current;
  const existing = chapters.filter((c) => c.number === number);
  let revision = 1;
  if (args.revise === true) {
    if (!existing.length) fail('CHAPTER_NOT_FOUND', `Chapter ${number} has not been saved yet; save it without revise first.`);
    revision = Math.max(2, ...existing.map((c) => c.revision + 1));
  } else {
    if (existing.length) fail('CHAPTER_EXISTS', `Chapter ${number} is already saved (${existing.at(-1).path}). Saved chapters are immutable: pass revise: true to save a new revision.`);
    if (number > current) invalid(`number ${number} would skip ahead: the next chapter is ${current}.`);
  }
  const pov = (args.pov ?? info.guided.pov).map(oneLine).filter(Boolean);

  // Plot points: every named ID must exist; resolved ones are closed in the same commit.
  const plotPath = `${canon.path}/13_PLOT_POINTS.md`;
  const plotFile = (advanced.length || resolved.length) ? await snapshot.optional(plotPath) : null;
  const points = plotFile ? parsePlotPoints(plotFile.text) : [];
  for (const id of [...advanced, ...resolved]) if (!points.some((p) => p.id === id)) fail('PLOTPOINT_UNKNOWN', `Unknown plot point ${id}.`);
  const plotUpdate = resolved.length
    ? applyPlotPointOps(plotFile.text, resolved.map((id) => ({ op: 'update', id, status: 'RESOLVED' })), { chapter: number })
    : null;

  const file = `${pad(number)}_${chapterSlug(title)}${revision > 1 ? `.r${revision}` : ''}.md`;
  const path = `${dir}/${file}`;
  if ((await snapshot.tree()).includes(path)) fail('CHAPTER_EXISTS', `${path} already exists.`);
  const chapter = renderChapter({ chapter: number, title, pov, plot_points_advanced: advanced, plot_points_resolved: resolved, saved_at: new Date().toISOString(), revision }, text);

  const ledgerPath = `${canon.path}/11_LIVE_SESSION_LEDGER.md`;
  const ledger = await snapshot.read(ledgerPath);
  const entry = `## ${canon.prefix}-CH-${pad(number)} — ${title}${revision > 1 ? ` (r${revision})` : ''}\n**Status:** SAVED\n\n- ${path}\n`;
  const files = [
    { path, text: chapter },
    { path: ledgerPath, text: `${ledger.text.trimEnd()}\n\n${entry}` },
    ...(plotUpdate ? [{ path: plotPath, text: plotUpdate.text }] : []),
  ];
  const summary = {
    canon: canon.id, grounding_sha: snapshot.sha, chapter: number, revision, path, files: files.map((f) => f.path),
    plot_points_advanced: advanced, plot_points_resolved: resolved, ledger_append: entry,
  };
  if (!apply) return { status: 'DRY_RUN', ...summary, message: 'Nothing was written. Call again with apply: true to save this chapter.' };
  const message = `${canon.id} chapter ${pad(number)}${revision > 1 ? ` r${revision}` : ''}: ${title}`.slice(0, 72);
  // Another chapter or a plot point edit landing first means this plan is stale; anything else is rebased over.
  const done = await commitFiles(config, fetcher, snapshot, files, message, { watch: [`${dir}/`, plotPath] });
  return { status: 'SAVED', ...summary, commit_sha: done.commit_sha, verified: true, ...rebasedNote(done) };
}
