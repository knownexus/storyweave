import { parseCapture, splitMessages } from './capture.mjs';
import { fail } from './errors.mjs';
import { openCanon, parseState } from './scene.mjs';

const CAP = /^CAP-([A-Z0-9_]+)-\d{8}-\d{6}$/;
export const TX = /^TX-[A-Z0-9_]+-\d{8}-\d{3,}$/;
const ROLE_LINE = /^### (USER|ASSISTANT)[ \t]*\r?$/m;
const DEFAULT_CHARS = 60_000;
const LIST_MAX = 50;

/** `- key: value` blocks of a simple YAML list, as flat objects of their scalar fields. */
function listBlocks(text, section) {
  const start = section ? text.search(new RegExp(`^${section}:\\s*$`, 'm')) : 0;
  if (start < 0) return [];
  const body = text.slice(start);
  const items = body.split(/^\s*-\s+(?=[A-Za-z_]+:)/m).slice(1);
  return items.map((item) => {
    const out = {};
    for (const m of item.matchAll(/^\s*([A-Za-z_]+):[ \t]*(\S.*?)?[ \t]*$/gm)) if (!(m[1] in out)) out[m[1]] = (m[2] ?? '').replace(/^['"]|['"]$/g, '');
    return out;
  });
}

const join = (...parts) => parts.join('/').replace(/\/+/g, '/');
const dir = (p) => p.slice(0, p.lastIndexOf('/'));

/** Messages after the header, numbered from `first`. */
function numbered(text, first, path) {
  const at = text.search(ROLE_LINE);
  if (at < 0) fail('TRANSCRIPT_INVALID', `${path} contains no ### USER / ### ASSISTANT message blocks.`);
  return splitMessages(text.slice(at)).map((m, i) => ({ n: first + i, role: m.role, text: m.body }));
}

export async function packageIndex(snapshot, base) {
  const index = await snapshot.optional(`${base}/transcripts/packages.yaml`);
  return index ? listBlocks(index.text, 'packages').filter((p) => p.id) : [];
}

async function listing(snapshot, canon) {
  const base = canon.path;
  const root = canon.capture_root?.replace(/\/$/, '');
  const tree = await snapshot.tree();
  const captures = root
    ? tree.filter((p) => p.startsWith(`${root}/CAP-`) && p.endsWith('.md') && !p.slice(root.length + 1).includes('/')).map((p) => p.slice(root.length + 1, -3)).sort()
    : [];
  const packages = (await packageIndex(snapshot, base)).map((p) => p.id);
  const state = await snapshot.read(`${base}/00_CURRENT_STATE.md`);
  return {
    saved_endpoint: parseState(state.text).saved_endpoint,
    captures: { count: captures.length, ids: captures.slice(-LIST_MAX) },
    packages: { count: packages.length, ids: packages.slice(-LIST_MAX) },
    next_step: 'Call read_transcript with one of these ids. Use last: N for the end of a transcript, or from/to for a range.',
  };
}

async function loadCapture(snapshot, canon, id) {
  const root = canon.capture_root?.replace(/\/$/, '');
  if (!root) fail('CAPTURE_NOT_ROUTED', `Canon ${canon.id} has no live-capture routing in the registry.`);
  const path = `${root}/${id}.md`;
  const source = await snapshot.optional(path);
  if (!source) fail('TRANSCRIPT_NOT_FOUND', `No capture ${id} in canon ${canon.id}.`);
  const parsed = parseCapture(source.text, canon.id, CAP.exec(id)[1], path);
  const captured_at = /^captured_at:\s*(\S+)\s*$/m.exec(source.text)?.[1] ?? null;
  const messages = parsed.messages.map((m, i) => ({ n: i + 1, role: m.role, text: m.body }));
  return { kind: 'capture', paths: [path], captured_at, total: messages.length, parts: [{ start: 1, end: messages.length, load: async () => messages }] };
}

export async function loadPackage(snapshot, canon, id) {
  const base = canon.path;
  const entry = (await packageIndex(snapshot, base)).find((p) => p.id === id);
  if (!entry?.manifest) fail('TRANSCRIPT_NOT_FOUND', `No transcript package ${id} in ${base}/transcripts/packages.yaml.`);
  const manifestPath = join(base, entry.manifest);
  const manifest = await snapshot.read(manifestPath);
  const parts = listBlocks(manifest.text, 'parts')
    .filter((p) => p.file && /^\d+$/.test(p.messages_start ?? '') && /^\d+$/.test(p.messages_end ?? ''))
    .map((p) => {
      const path = join(dir(manifestPath), p.file);
      const start = Number(p.messages_start);
      return { path, start, end: Number(p.messages_end), load: async () => numbered((await snapshot.read(path)).text, start, path) };
    });
  if (!parts.length) fail('TRANSCRIPT_INVALID', `${manifestPath} lists no message shards.`);
  return { kind: 'package', paths: [manifestPath], captured_at: null, total: Math.max(...parts.map((p) => p.end)), parts };
}

/**
 * Exact transcript text by message number. With no id, lists the captures and packages that exist.
 * Returns whole messages only, oldest first, up to max_chars (always at least one); next_from continues.
 */
export async function readTranscript(config, fetcher, args) {
  const { snapshot, canon } = await openCanon(config, fetcher, args);
  const head = { status: 'OK', canon: canon.id, grounding_sha: snapshot.sha };
  if (!args.id) return { ...head, ...(await listing(snapshot, canon)) };

  const [id, suffix] = String(args.id).split('#');
  let { from, to } = args;
  if (suffix !== undefined) {
    if (!/^\d+$/.test(suffix)) fail('TRANSCRIPT_ID_INVALID', 'A message suffix must be digits, as in CAP-…#0042.');
    if (from === undefined && to === undefined && args.last === undefined) from = to = Number(suffix);
  }
  let t;
  if (CAP.test(id)) t = await loadCapture(snapshot, canon, id);
  else if (TX.test(id)) t = await loadPackage(snapshot, canon, id);
  else fail('TRANSCRIPT_ID_INVALID', 'id must be a capture (CAP-…) or transcript package (TX-…) ID; omit it to list them.');

  if (args.last !== undefined) from = Math.max(1, t.total - args.last + 1);
  from ??= 1;
  to = Math.min(to ?? t.total, t.total);
  if (from > t.total) fail('TRANSCRIPT_RANGE', `${id} has ${t.total} messages; from ${from} is past the end.`, { total_messages: t.total });
  if (to < from) fail('TRANSCRIPT_RANGE', 'to must not be before from.', { total_messages: t.total });

  const budget = args.max_chars ?? DEFAULT_CHARS;
  const messages = [];
  let used = 0;
  let stopped = false;
  for (const part of t.parts.filter((p) => p.end >= from && p.start <= to).sort((a, b) => a.start - b.start)) {
    if (part.path) t.paths.push(part.path);
    for (const m of await part.load()) {
      if (m.n < from || m.n > to) continue;
      if (messages.length && used + m.text.length > budget) { stopped = true; break; }
      messages.push(m);
      used += m.text.length;
    }
    if (stopped) break;
  }
  const lastN = messages.at(-1)?.n ?? from - 1;
  return {
    ...head,
    id,
    kind: t.kind,
    ...(t.captured_at ? { captured_at: t.captured_at } : {}),
    total_messages: t.total,
    from,
    to: lastN,
    complete: lastN >= to,
    ...(lastN < to ? { next_from: lastN + 1, note: 'Character budget reached; call again with from: next_from for the rest.' } : {}),
    messages,
    paths: t.paths,
    evidence: 'Exact saved wording: what was said, not canon. Quote it; never paraphrase it into a save.',
  };
}

/**
 * The last `count` messages up to `upto` (default: the end), oldest first. Each is cut to `each`
 * characters and the oldest are dropped until the total fits `max`.
 */
export async function tailTranscript(snapshot, canon, id, { upto, count, max, each }) {
  const t = await (CAP.test(id) ? loadCapture(snapshot, canon, id) : loadPackage(snapshot, canon, id));
  const to = Math.min(upto ?? t.total, t.total);
  const from = Math.max(1, to - count + 1);
  const found = [];
  for (const part of t.parts.filter((p) => p.end >= from && p.start <= to).sort((a, b) => a.start - b.start)) {
    for (const m of await part.load()) if (m.n >= from && m.n <= to) found.push(m);
  }
  const messages = [];
  let used = 0;
  for (const m of found.reverse()) {
    const text = m.text.length > each ? `${m.text.slice(0, each)}…` : m.text;
    if (messages.length && used + text.length > max) break;
    messages.unshift({ ...m, text });
    used += text.length;
  }
  return { id, from: messages[0]?.n ?? from, to, total_messages: t.total, messages };
}
