import { fail } from './errors.mjs';
import { openCanon } from './open.mjs';
import { loadMode, requireGuided } from './mode.mjs';
import { commitFiles } from './commit.mjs';
import { chapterDirPath, listChapters, currentChapter, rebasedNote } from './chapters.mjs';

export const PP_TYPES = ['immediate', 'upcoming', 'long-term'];
export const PP_STATUSES = ['OPEN', 'DUE', 'RESOLVED', 'DROPPED'];

const HEADING = /^## (PP-\d{3,}) — (.+?)\s*$/;
const FIELD = /^- \*\*([A-Za-z]+):\*\*[ \t]*(.*?)\s*$/;
const KNOWN = new Set(['type', 'status', 'target', 'involves', 'note', 'added']);
const bad = (msg) => fail('PLOTPOINTS_INVALID', msg);

function split(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const first = lines.findIndex((l) => l.startsWith('## PP-'));
  if (first === -1) {
    if (lines.some((l) => l.startsWith('## '))) bad('Plot point file has an unrecognised "## " heading.');
    return { header: lines.join('\n'), body: [] };
  }
  return { header: lines.slice(0, first).join('\n'), body: lines.slice(first) };
}

export function parsePlotPoints(text) {
  const { body } = split(text);
  const points = [];
  const seen = new Set();
  let cur = null;
  const finish = () => {
    if (!cur) return;
    if (!cur.type) bad(`${cur.id} is missing Type.`);
    if (!cur.status) bad(`${cur.id} is missing Status.`);
    // Keep hand-written lines verbatim, minus the blank lines around them.
    const ex = cur.extra;
    while (ex.length && !ex[0].trim()) ex.shift();
    while (ex.length && !ex.at(-1).trim()) ex.pop();
    points.push(cur);
  };
  for (const line of body) {
    if (line.startsWith('## ')) {
      finish();
      const m = HEADING.exec(line);
      if (!m) bad('Malformed plot point heading.');
      if (seen.has(m[1])) bad(`Duplicate plot point ID ${m[1]}.`);
      seen.add(m[1]);
      cur = { id: m[1], title: m[2], type: '', status: '', target: null, involves: [], note: '', added: '', extra: [] };
      continue;
    }
    if (!cur) continue;
    const f = FIELD.exec(line);
    const key = f?.[1].toLowerCase();
    if (!KNOWN.has(key)) {
      // Unrecognised content (note continuations, extra fields, free text) belongs to this entry.
      cur.extra.push(line);
      continue;
    }
    const value = f[2];
    switch (key) {
      case 'type':
        if (!PP_TYPES.includes(value)) bad(`${cur.id} has unknown type.`);
        cur.type = value;
        break;
      case 'status':
        if (!PP_STATUSES.includes(value)) bad(`${cur.id} has unknown status.`);
        cur.status = value;
        break;
      case 'target':
        if (value === 'unscheduled' || value === '') cur.target = null;
        else if (/^\d+$/.test(value)) cur.target = Number(value);
        else bad(`${cur.id} has an invalid target.`);
        break;
      case 'involves': cur.involves = value.split(',').map((s) => s.trim()).filter(Boolean); break;
      case 'note': cur.note = value; break;
      case 'added': cur.added = value; break;
      default: break;
    }
  }
  finish();
  return points;
}

function renderPoint(p) {
  return [
    `## ${p.id} — ${p.title}`,
    '',
    `- **Type:** ${p.type}`,
    `- **Status:** ${p.status}`,
    `- **Target:** ${p.target === null ? 'unscheduled' : p.target}`,
    `- **Involves:** ${p.involves.join(', ')}`,
    `- **Note:** ${p.note}`,
    `- **Added:** ${p.added}`,
    ...(p.extra?.length ? ['', ...p.extra] : []),
  ].join('\n');
}

function render(header, points) {
  const head = header.replace(/\s+$/, '');
  const parts = [];
  if (head) parts.push(head);
  for (const p of points) parts.push(renderPoint(p));
  return parts.join('\n\n') + '\n';
}

function oneLine(value, what) {
  const s = String(value ?? '');
  if (s.split(/\r?\n/).some((l) => l.startsWith('## '))) bad(`${what} must not contain a line starting with "## ".`);
  return s.replace(/\s*\r?\n\s*/g, ' ').trim();
}

function checkTarget(t) {
  if (t === null || t === undefined) return null;
  if (!Number.isInteger(t) || t < 0) bad('target must be a non-negative integer or null.');
  return t;
}

export function applyPlotPointOps(text, ops, ctx) {
  const { header } = split(text);
  const points = parsePlotPoints(text);
  const changes = [];
  for (const op of ops ?? []) {
    if (op?.op === 'add') {
      const title = oneLine(op.title, 'title');
      if (!title) bad('title is required.');
      if (!PP_TYPES.includes(op.type)) bad('type must be one of ' + PP_TYPES.join(', ') + '.');
      if (points.some((p) => p.title.toLowerCase() === title.toLowerCase())) fail('PLOTPOINT_DUPLICATE', `A plot point titled "${title}" already exists.`);
      const max = points.reduce((m, p) => Math.max(m, Number(p.id.slice(3))), 0);
      const p = {
        id: `PP-${String(max + 1).padStart(3, '0')}`, title, type: op.type, status: 'OPEN',
        target: checkTarget(op.target),
        involves: (op.involves ?? []).map((s) => oneLine(s, 'involves').replace(/,/g, ' ')).filter(Boolean),
        note: oneLine(op.note, 'note'), added: `chapter ${ctx.chapter}`, extra: [],
      };
      points.push(p);
      changes.push(`added ${p.id} (${p.type}): ${p.title}`);
    } else if (op?.op === 'update') {
      const p = points.find((x) => x.id === op.id);
      if (!p) fail('PLOTPOINT_UNKNOWN', `Unknown plot point ${op.id}.`);
      if (p.status === 'RESOLVED' || p.status === 'DROPPED') fail('PLOTPOINT_CLOSED', `${p.id} is ${p.status} and cannot be changed.`);
      if (op.status !== undefined) {
        if (!PP_STATUSES.includes(op.status)) bad('status must be one of ' + PP_STATUSES.join(', ') + '.');
        p.status = op.status;
      }
      if (op.type !== undefined) {
        if (!PP_TYPES.includes(op.type)) bad('type must be one of ' + PP_TYPES.join(', ') + '.');
        p.type = op.type;
      }
      if (op.target !== undefined) p.target = checkTarget(op.target);
      if (op.note !== undefined) p.note = oneLine(op.note, 'note');
      changes.push(`updated ${p.id}`);
    } else {
      bad('Unknown plot point op.');
    }
  }
  return { text: render(header, points), points, changes };
}

export function duePlotPoints(points, currentChapter) {
  return points.filter((p) => (p.status === 'OPEN' || p.status === 'DUE')
    && (p.status === 'DUE' || p.type === 'immediate' || (p.target !== null && p.target <= currentChapter)));
}

export async function loadPlotPoints(snapshot, canon) {
  const file = await snapshot.optional(`${canon.path}/13_PLOT_POINTS.md`);
  return file ? parsePlotPoints(file.text) : [];
}

export async function listPlotPoints(config, fetcher, args) {
  const { snapshot, canon } = await openCanon(config, fetcher, args);
  const info = await loadMode(snapshot);
  requireGuided(info, 'list_plot_points');
  const current = currentChapter(await listChapters(snapshot, chapterDirPath(canon, info.guided)));
  const all = await loadPlotPoints(snapshot, canon);
  const points = all.filter((p) => (!args.status || p.status === args.status) && (!args.type || p.type === args.type));
  return { status: 'OK', canon: canon.id, grounding_sha: snapshot.sha, current_chapter: current, points, due: duePlotPoints(all, current) };
}

// Header of templates/canon/13_PLOT_POINTS.md (embedded: the Worker has no filesystem).
const plotPointsHeader = (canonId) => `# Plot Points

**BRANCH GUARD:** ${canonId} persistent canon only. Never use this file to update any other canon.

**Purpose:** guided story mode's plan of upcoming beats, so each chapter knows what is due. Managed through the plot point tools; edit by hand only to fix mistakes.

Fields: **Type** (\`immediate\` = due now, \`upcoming\` = scheduled for a chapter, \`long-term\` = payoff later), **Status** (\`OPEN\`, \`DUE\`, \`RESOLVED\`, \`DROPPED\`), **Target** (chapter number or \`unscheduled\`), **Involves** (comma-separated names), **Note**, **Added** (chapter when created).

---
`;

export async function updatePlotPoints(config, fetcher, args) {
  const apply = args.apply === true;
  if (apply && !config.writesEnabled) fail('WRITES_DISABLED', 'Writes are off. Set STORYWEAVE_CHECKPOINT_WRITES=enabled on the server to allow plot point updates.');
  if (!Array.isArray(args.ops) || args.ops.length === 0) fail('ARGUMENT_INVALID', 'ops: provide at least one operation.');
  const { snapshot, canon } = await openCanon(config, fetcher, args);
  const info = await loadMode(snapshot);
  requireGuided(info, 'update_plot_points');
  const chapter = currentChapter(await listChapters(snapshot, chapterDirPath(canon, info.guided)));
  const path = `${canon.path}/13_PLOT_POINTS.md`;
  const existing = await snapshot.optional(path);
  const base = existing ? existing.text : plotPointsHeader(canon.id);
  const result = applyPlotPointOps(base, args.ops, { chapter });
  const summary = { canon: canon.id, grounding_sha: snapshot.sha, changes: result.changes, points: result.points };
  if (!apply) return { status: 'DRY_RUN', ...summary, message: 'Nothing was written. Call again with apply: true to commit these changes.' };
  const dir = chapterDirPath(canon, info.guided);
  const done = await commitFiles(config, fetcher, snapshot, [{ path, text: result.text }], `${canon.id} plot points: ${result.changes[0]}`, { watch: [`${dir}/`] });
  return { status: 'UPDATED', ...summary, commit_sha: done.commit_sha, verified: true, ...rebasedNote(done) };
}
