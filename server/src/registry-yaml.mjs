import { fail } from './errors.mjs';

/**
 * A small reader for the registry files (locations.yaml / characters.yaml): a top-level key holding a
 * list of flat maps, written either block style or as flow maps. Anything else is refused rather than
 * guessed at, because a wrong guess would silently regenerate the wrong scene IDs.
 */

export function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function scalar(raw) {
  const t = raw.trim();
  if (t === '' || t === 'null' || t === '~') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^-?\d+$/.test(t)) return Number(t);
  if (t.startsWith('"')) {
    if (!t.endsWith('"') || t.length < 2) throw new Error('unterminated string');
    return JSON.parse(t);
  }
  if (t.startsWith("'")) {
    if (!t.endsWith("'") || t.length < 2) throw new Error('unterminated string');
    return t.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[[{&*!|>]/.test(t) || /:\s/.test(t) || t.endsWith(':')) throw new Error('unsupported YAML value');
  return t;
}

/** Split on top-level commas, honouring quotes and nesting. */
function splitFlow(inner) {
  const parts = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) { parts.push(inner.slice(start, i)); start = i + 1; }
  }
  if (quote || depth !== 0) throw new Error('unbalanced flow collection');
  const last = inner.slice(start);
  if (last.trim() || parts.length) parts.push(last);
  return parts.filter((p, i) => p.trim() || i < parts.length - 1);
}

export function splitKey(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; } else if (c === '"' || c === "'") quote = c;
    else if (c === ':' && (i === text.length - 1 || text[i + 1] === ' ')) return [scalar(text.slice(0, i)), text.slice(i + 1)];
  }
  throw new Error('expected "key: value"');
}

export function value(raw) {
  const t = raw.trim();
  if (t.startsWith('[')) {
    if (!t.endsWith(']')) throw new Error('unterminated list');
    return splitFlow(t.slice(1, -1)).map(value);
  }
  if (t.startsWith('{')) {
    if (!t.endsWith('}')) throw new Error('unterminated map');
    return Object.fromEntries(splitFlow(t.slice(1, -1)).map((p) => { const [k, v] = splitKey(p.trim()); return [k, value(v)]; }));
  }
  return scalar(t);
}

export function parseRegistryList(text, key, file) {
  const bad = (n, why) => fail('REGISTRY_UNSUPPORTED', `${file} line ${n}: ${why}. Use simple block or flow style, or fix it and run scene_registry.py --write instead.`);
  const lines = text.split(/\r?\n/).map((l, i) => ({ n: i + 1, text: stripComment(l).replace(/\s+$/, '') })).filter((l) => l.text.trim());
  if (!lines.length) return [];
  const head = lines[0];
  if (head.text !== `${key}:` && head.text !== `${key}: []`) bad(head.n, `expected "${key}:" first`);
  const items = [];
  let item = null, itemIndent = -1, pendingKey = null;
  for (const l of lines.slice(1)) {
    const indent = /^ */.exec(l.text)[0].length;
    const body = l.text.trim();
    try {
      if (body.startsWith('- ') || body === '-') {
        const rest = body.slice(1).trim();
        if (pendingKey && indent > itemIndent) { item[pendingKey].push(value(rest)); continue; }
        item = {}; items.push(item); itemIndent = indent; pendingKey = null;
        if (!rest) continue;
        if (rest.startsWith('{')) Object.assign(item, value(rest));
        else { const [k, v] = splitKey(rest); if (v.trim()) item[k] = value(v); else { item[k] = []; pendingKey = k; } }
      } else {
        if (!item || indent <= itemIndent) bad(l.n, 'unexpected indentation');
        const [k, v] = splitKey(body);
        pendingKey = null;
        if (v.trim()) item[k] = value(v); else { item[k] = []; pendingKey = k; }
      }
    } catch (e) {
      if (e.code) throw e;
      bad(l.n, e.message);
    }
  }
  items.forEach((it, i) => {
    if (typeof it.id !== 'string' || typeof it.name !== 'string') bad(0, `entry ${i + 1} needs a string id and name`);
    if (it.aliases != null && (!Array.isArray(it.aliases) || it.aliases.some((a) => typeof a !== 'string'))) bad(0, `entry ${it.id}: aliases must be a list of strings`);
  });
  return items;
}

// Name matching exactly as scene_registry.py does it.
export function norm(text) {
  let t = String(text).replaceAll('’', "'").replaceAll('`', '').trim().toLowerCase().replace(/\s+/g, ' ');
  t = t.replace(/\.+$/, '').trim();
  return t.replace(/^(the|a|an) /, '');
}

export function nameTable(items) {
  const names = new Map();
  for (const it of items) for (const n of [it.name, ...(it.aliases ?? [])]) {
    const k = norm(n);
    if (!names.has(k)) names.set(k, new Set());
    names.get(k).add(it.id);
  }
  return names;
}

export function resolveLocation(names, text) {
  for (const candidate of [text, text.replace(/\s*\(.*?\)/g, '')]) {
    const hit = names.get(norm(candidate));
    if (hit) return [...hit];
  }
  return [];
}

const PLACEHOLDERS = new Set(['', 'todo', 'none', 'none yet', '-', '—']);

export function presentNames(present) {
  if (present == null || PLACEHOLDERS.has(norm(present))) return [];
  const text = present.replace(/\s*\([^)]*\)/g, '');
  return text.split(/,\s*|\s+and\s+/).map((n) => n.trim()).filter(Boolean);
}
