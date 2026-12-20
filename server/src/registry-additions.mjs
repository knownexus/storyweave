import { fail } from './errors.mjs';
import { nameTable, norm, parseRegistryList } from './registry-yaml.mjs';

/**
 * Append-only registry additions for a checkpoint: new locations and characters discovered in play.
 *
 * Existing entries are never changed, reordered or removed. New entries are checked the way
 * `scene_registry.py --check` checks the registry (ID shape, unique IDs, unique names and aliases,
 * status, parent chain, sheet present), appended to locations.yaml / characters.yaml, and the
 * generated registry.json and LOCATION_LOOKUP.md are extended to match what `scene_registry.py --write`
 * would produce. Existing generated content is copied from the committed bundle (Python's own
 * output), and the committed lookup must re-render byte-for-byte first, so a stale registry or a
 * rendering difference is refused rather than written.
 */

export const STATUSES = ['established', 'design', 'inferred', 'unstated'];
export const MAX_ADDITIONS = 20;
const ID = { locations: /^LOC-[a-z0-9][a-z0-9-]*$/, characters: /^CHR-[a-z0-9][a-z0-9-]*$/ };
const PREFIX = { locations: 'LOC-', characters: 'CHR-' };
const KIND = /^[a-z][a-z0-9 -]{0,39}$/;

const invalid = (message, details) => fail('REGISTRY_ADDITION_INVALID', message, details);

function text(value, max, what, { optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return null;
    invalid(`${what} is required.`);
  }
  if (typeof value !== 'string') invalid(`${what} must be a string.`);
  const t = value.trim();
  if ((!t && !optional) || t.length > max || /[\u0000-\u001f\u007f|`]/.test(t)) {
    invalid(`${what} must be one plain line of at most ${max} characters without "|" or backticks.`);
  }
  return t;
}

export function slug(name) {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function names(entry, what) {
  const aliases = entry.aliases ?? [];
  if (!Array.isArray(aliases) || aliases.length > 10) invalid(`${what}.aliases must be a list of at most 10 names.`);
  return { name: text(entry.name, 100, `${what}.name`), aliases: aliases.map((a, i) => text(a, 100, `${what}.aliases[${i}]`)) };
}

function id(table, entry, name, what) {
  const value = entry.id === undefined || entry.id === null ? `${PREFIX[table]}${slug(name)}` : entry.id;
  if (typeof value !== 'string' || !ID[table].test(value) || value.length > 80) {
    invalid(`${what}.id ${JSON.stringify(value)} must look like ${PREFIX[table]}lower-case-words${entry.id ? '' : ' (pass an explicit id: this name has no usable letters)'}.`);
  }
  return value;
}

/**
 * Validate and complete the requested additions against the current registry.
 * @param request   { locations?: [...], characters?: [...] } as sent to prepare_checkpoint
 * @param registry  { locations, characters } parsed from the canon's YAML files
 * @param options   { source: default provenance, sheetExists(relativePath) => boolean }
 * @returns null when nothing is requested, else { locations, characters } fully specified entries
 */
export function resolveAdditions(request, registry, { source, sheetExists }) {
  const want = { locations: request?.locations ?? [], characters: request?.characters ?? [] };
  if (!want.locations.length && !want.characters.length) return null;
  const out = { locations: [], characters: [] };
  for (const table of ['locations', 'characters']) {
    if (want[table].length > MAX_ADDITIONS) invalid(`At most ${MAX_ADDITIONS} ${table} can be added in one checkpoint.`);
    const ids = new Set(registry[table].map((e) => e.id));
    const taken = nameTable(registry[table]);
    want[table].forEach((entry, i) => {
      const what = `registry_additions.${table}[${i}]`;
      const { name, aliases } = names(entry, what);
      for (const n of [name, ...aliases]) {
        const key = norm(n);
        if (!key) invalid(`${what}: ${JSON.stringify(n)} is not a usable name.`);
        const hit = taken.get(key);
        if (hit) {
          fail('REGISTRY_NAME_TAKEN', `${what}: ${JSON.stringify(n)} already names ${[...hit].join(', ')}. Use that entry, or choose a distinct name or alias.`, { name: n, ids: [...hit] });
        }
        taken.set(key, new Set([`${what}`]));
      }
      const newId = id(table, entry, name, what);
      if (ids.has(newId)) {
        fail('REGISTRY_ID_TAKEN', `${what}: ${newId} is already registered. Use that entry, or pass a different id.`, { id: newId });
      }
      ids.add(newId);
      if (table === 'locations') {
        const parent = entry.parent ?? null;
        if (parent !== null && (typeof parent !== 'string' || !ids.has(parent) || parent === newId)) {
          invalid(`${what}.parent ${JSON.stringify(parent)} must be a registered location ID or one added earlier in this list.`);
        }
        const kind = entry.kind === undefined || entry.kind === null ? 'place' : entry.kind;
        if (typeof kind !== 'string' || !KIND.test(kind)) invalid(`${what}.kind must be a short lower-case word such as place, building, area, city or planet.`);
        const status = entry.status ?? 'established';
        if (!STATUSES.includes(status)) invalid(`${what}.status must be one of ${STATUSES.join(', ')}.`);
        out.locations.push({
          id: newId, name, aliases, parent, kind, status,
          source: text(entry.source ?? source, 200, `${what}.source`),
          note: text(entry.note ?? '', 300, `${what}.note`, { optional: true }) ?? '',
        });
      } else {
        const sheet = text(entry.sheet, 200, `${what}.sheet`, { optional: true }) || null;
        if (sheet !== null && (!/^[A-Za-z0-9_./-]+$/.test(sheet) || sheet.split('/').some((x) => !x || x === '.' || x === '..') || !sheetExists(sheet))) {
          invalid(`${what}.sheet must be an existing file in the canon directory, such as 01_Character_Bible.md.`);
        }
        out.characters.push({ id: newId, name, aliases, sheet });
      }
    });
  }
  return out;
}

const q = (s) => JSON.stringify(s); // a JSON string is a valid YAML double-quoted scalar

function renderItem(table, e, indent) {
  const p = ' '.repeat(indent);
  const fields = table === 'locations'
    ? [['id', e.id], ['name', q(e.name)], ['aliases', `[${e.aliases.map(q).join(', ')}]`], ['parent', e.parent ?? 'null'],
      ['kind', q(e.kind)], ['status', e.status], ['source', q(e.source)], ['note', q(e.note)]]
    : [['id', e.id], ['name', q(e.name)], ['aliases', `[${e.aliases.map(q).join(', ')}]`], ['sheet', e.sheet === null ? 'null' : q(e.sheet)]];
  return fields.map(([k, v], i) => `${p}${i ? '  ' : '- '}${k}: ${v}\n`).join('');
}

/** Append entries to a registry YAML file in its own list indentation; re-parse to prove the result. */
export function appendYaml(fileText, table, entries, path) {
  const existing = fileText === null ? [] : parseRegistryList(fileText, table, path);
  let base = fileText ?? `${table}:\n`;
  const empty = new RegExp(`^${table}:[ \\t]*\\[\\][ \\t]*(#.*)?$`, 'm');
  if (!existing.length && empty.test(base)) base = base.replace(empty, `${table}:`);
  if (!base.endsWith('\n')) base += '\n';
  const indent = /^( *)- /m.exec(base.slice(base.search(new RegExp(`^${table}:`, 'm'))))?.[1].length ?? 2;
  const out = base + entries.map((e) => renderItem(table, e, indent)).join('');
  const parsed = parseRegistryList(out, table, path);
  const added = parsed.slice(existing.length);
  if (parsed.length !== existing.length + entries.length || JSON.stringify(added) !== JSON.stringify(entries)) {
    fail('REGISTRY_UNSUPPORTED', `${path}: the new entries could not be appended safely. Add them by hand and run scene_registry.py --write.`);
  }
  return out;
}

const py = (v) => (v === null || v === undefined ? 'None' : v === true ? 'True' : v === false ? 'False' : String(v));
const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** LOCATION_LOOKUP.md exactly as scene_registry.py render_lookup writes it, from bundle locations. */
export function renderLookup(locations) {
  const out = ['# Location lookup (generated)', '',
    '**Generated** by `control/tools/scene_registry.py --write` from `locations.yaml` and `characters.yaml`. ' +
    'Do not edit this file; edit the YAML and regenerate.', '',
    '## All known locations', '',
    '| ID | Name | Aliases | Path | Kind | Status | Source / note |', '|---|---|---|---|---|---|---|'];
  const rows = locations.map((l, i) => ({ l, i, key: py(l.path).toLowerCase() }))
    .sort((a, b) => byPath(a.key, b.key) || a.i - b.i);
  for (const { l } of rows) {
    const alias = (l.aliases ?? []).join('; ') || '—';
    const note = [l.source, l.note].filter((x) => x).map(py).join('; ') || '—';
    const kind = 'kind' in l ? py(l.kind) : '';
    const status = 'status' in l ? py(l.status) : '';
    out.push(`| \`${l.id}\` | ${l.name} | ${alias} | ${l.path} | ${kind} | ${status} | ${note} |`);
  }
  return out.join('\n') + '\n';
}

function locPath(byId, id) {
  const parts = [], seen = new Set();
  while (id && !seen.has(id) && byId.has(id)) {
    seen.add(id);
    parts.push(byId.get(id).name);
    id = byId.get(id).parent;
  }
  return parts.reverse().join(' > ');
}

/**
 * The generated files after the additions: { bundle, lookup } texts (lookup null when no location
 * is added). Refuses with REGISTRY_STALE when the committed generated files do not match the YAML.
 */
export function generatedWithAdditions({ registry, bundleText, lookupText, additions, scene }) {
  const stale = (what) => fail('REGISTRY_STALE', `${what} does not match the registry YAML. Run control/tools/scene_registry.py --write, commit, then checkpoint again.`);
  if (bundleText === null) stale('registry/registry.json is missing and');
  const data = JSON.parse(bundleText);
  const same = (bundled, listed) => Array.isArray(bundled) && bundled.length === listed.length &&
    bundled.every((b, i) => b.id === listed[i].id && b.name === listed[i].name && (b.parent ?? null) === (listed[i].parent ?? null));
  if (!same(data.locations, registry.locations)) stale('registry/registry.json (locations)');
  if (!same(data.characters, registry.characters)) stale('registry/registry.json (characters)');
  if (additions.locations.length && lookupText !== renderLookup(data.locations)) stale('registry/LOCATION_LOOKUP.md');

  const byId = new Map([...data.locations, ...additions.locations].map((l) => [l.id, l]));
  data.locations.push(...additions.locations.map((l) => ({ ...l, path: locPath(byId, l.id) })));
  data.characters.push(...additions.characters.map(({ id, name, aliases, sheet }) => ({ id, name, aliases, sheet })));
  if (scene) data.scene = scene;
  return {
    bundle: JSON.stringify(data, null, 2) + '\n',
    lookup: additions.locations.length ? renderLookup(data.locations) : null,
  };
}
