import { fail } from './errors.mjs';
import { parseYaml } from './config-yaml.mjs';
import { nameTable, norm, parseRegistryList, presentNames } from './registry-yaml.mjs';
import { openCanon, parseState } from './scene.mjs';
import { tokens } from './search.mjs';

export const DEFAULT_SOURCES = ['07a_Communication_and_Knowledge_Invariants.md', '01_Character_Bible.md', '03_Relationship_Map.md', '05_Open_Threads.md', '11_LIVE_SESSION_LEDGER.md'];
const DEFAULT_SKIP = ['superseded', 'historical', 'example', 'hypothetical', 'test fixture'];
const rx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = (s) => s.replace(/\*\*|`/g, '').replace(/^\s*[-*]\s+/, '').trim();

/** config/knowledge.yaml (optional): which canon files carry knowledge statements, who the owner plays, headings to skip. */
export async function loadKnowledgeConfig(snapshot) {
  const file = await snapshot.optional('config/knowledge.yaml');
  const data = file ? parseYaml(file.text, 'config/knowledge.yaml') : {};
  const k = data?.knowledge ?? {};
  const strings = (v, what) => {
    if (v == null) return null;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) fail('CONFIG_INVALID', `config/knowledge.yaml: ${what} must be a list of strings.`);
    return v;
  };
  return {
    sources: strings(k.sources, 'knowledge.sources') ?? DEFAULT_SOURCES,
    playerCharacters: strings(k.player_characters, 'knowledge.player_characters') ?? [],
    skipHeadings: strings(k.skip_headings, 'knowledge.skip_headings') ?? DEFAULT_SKIP,
    configured: !!file,
  };
}

/** One sentence in the fixed grammar, or [] . `names` are canonical character names. */
export function parseStatement(line, names) {
  const text = clean(line);
  for (const character of names) {
    let m = new RegExp(`^${rx(character)} (now knows|knows|does not know) ([^.!?\\n]+)\\.$`, 'i').exec(text);
    if (m) return [{ character, statement: m[2].trim(), dimension: 'knowledge', state: /does not/i.test(m[1]) ? 'UNKNOWN' : 'KNOWN', route: 'EXPLICIT_KNOWLEDGE' }];
    m = new RegExp(`^${rx(character)} (witnessed|was told|remembers|cannot remember|does not remember) ([^.!?\\n]+)\\.$`, 'i').exec(text);
    if (!m) continue;
    const verb = m[1].toLowerCase(), statement = m[2].trim(), sealed = /cannot|does not/.test(verb);
    if (verb === 'witnessed') return [{ character, statement, dimension: 'witness', state: 'KNOWN', route: 'HISTORICAL_WITNESS' }];
    if (verb === 'was told') return [{ character, statement, dimension: 'knowledge', state: 'KNOWN', route: 'LATER_DISCLOSURE' }];
    const row = { character, statement, dimension: 'memory', state: sealed ? 'UNKNOWN' : 'KNOWN', route: sealed ? 'MEMORY_RESTRICTED' : 'EXPLICIT_MEMORY' };
    return sealed ? [row] : [row, { ...row, dimension: 'knowledge' }];
  }
  const only = /^Only (.+) witnessed ([^.!?\n]+)\.$/i.exec(text);
  if (only) {
    const who = only[1].split(/\s*,\s*|\s+and\s+/i).map((x) => names.find((n) => n.toLowerCase() === x.trim().toLowerCase()));
    if (who.length && who.every(Boolean)) {
      return names.map((character) => ({ character, statement: only[2].trim(), dimension: 'witness', state: who.includes(character) ? 'KNOWN' : 'UNKNOWN', route: 'EXCLUSIVE_WITNESS_LIST' }));
    }
  }
  return [];
}

/** Lines outside code fences, quotes and headings that mark material as superseded/hypothetical. */
export function activeLines(text, skipHeadings) {
  const skip = new RegExp(skipHeadings.map(rx).join('|'), 'i');
  const out = [];
  let fenced = false, blocked = 0;
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return; }
    if (fenced) return;
    const h = /^(#{1,6})\s+(.+)/.exec(line);
    if (h) {
      if (blocked && h[1].length <= blocked) blocked = 0;
      if (!blocked && skipHeadings.length && skip.test(h[2])) blocked = h[1].length;
    }
    if (!blocked && !/^\s*>/.test(line)) out.push({ line, number: i + 1 });
  });
  return out;
}

/**
 * Compile the knowledge statements of one canon at the pinned commit.
 * Statements in the ledger count only while their entry is PENDING or merged; nothing is inferred.
 */
export async function compileKnowledge(snapshot, canon, cfg, characters) {
  const names = [...new Set(characters.map((c) => c.name))];
  const facts = [], sources = [];
  for (const rel of cfg.sources) {
    const path = `${canon.path}/${rel}`;
    const file = await snapshot.optional(path);
    if (!file) continue;
    sources.push({ path, git_blob_sha: file.git_blob_sha });
    for (const { line, number } of activeLines(file.text, cfg.skipHeadings)) {
      for (const row of parseStatement(line, names)) {
        facts.push({ ...row, evidence: { path, line: number, text: clean(line).slice(0, 300) } });
      }
    }
  }
  const groups = new Map();
  for (const f of facts) {
    const key = `${f.character}\0${f.dimension}\0${norm(f.statement)}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const conflicts = [...groups.values()].filter((g) => new Set(g.map((f) => f.state)).size > 1)
    .map((g) => ({ character: g[0].character, dimension: g[0].dimension, statement: g[0].statement, facts: g.map((f) => ({ state: f.state, evidence: f.evidence })) }));
  return { facts, conflicts, sources };
}

// ---- tools ---------------------------------------------------------------------------------

/** Registry characters and the names on the state's Present line, resolved to canonical names. */
export async function loadCast(snapshot, canon) {
  const file = await snapshot.optional(`${canon.path}/registry/characters.yaml`);
  const characters = file ? parseRegistryList(file.text, 'characters', `${canon.path}/registry/characters.yaml`) : [];
  const names = nameTable(characters), byId = new Map(characters.map((c) => [c.id, c]));
  const state = await snapshot.optional(`${canon.path}/00_CURRENT_STATE.md`);
  const present = [], unresolved = [];
  for (const label of presentNames(state ? parseState(state.text).present : null)) {
    const ids = names.get(norm(label));
    if (ids && ids.size === 1) present.push(byId.get([...ids][0]));
    else unresolved.push(label);
  }
  return { characters, present, unresolved, resolve: (label) => { const ids = names.get(norm(label)); return ids?.size === 1 ? byId.get([...ids][0]) : null; } };
}

export async function getKnowledgeContext(config, fetcher, args) {
  const { snapshot, canon } = await openCanon(config, fetcher, args);
  const cfg = await loadKnowledgeConfig(snapshot);
  const cast = await loadCast(snapshot, canon);
  const unresolved = cast.unresolved.map((label) => ({ code: 'PRESENT_NAME_UNRESOLVED', label }));
  let chosen = cast.present;
  if (args.characters?.length) {
    chosen = [];
    for (const label of args.characters) {
      const c = cast.resolve(label);
      if (c) chosen.push(c); else unresolved.push({ code: 'CHARACTER_UNRESOLVED', label });
    }
  }
  const compiled = await compileKnowledge(snapshot, canon, cfg, cast.characters);
  const want = new Set(chosen.map((c) => c.name));
  const topic = args.topic ? new Set(tokens(args.topic)) : null;
  const facts = compiled.facts.filter((f) => want.has(f.character) && (!topic || tokens(f.statement).some((t) => topic.has(t))));
  return {
    status: facts.length ? 'FOUND' : 'NONE_RECORDED',
    canon: canon.id,
    grounding_sha: snapshot.sha,
    characters: chosen.map((c) => c.name),
    facts: facts.slice(0, args.limit ?? 60),
    truncated: facts.length > (args.limit ?? 60),
    conflicts: compiled.conflicts.filter((c) => want.has(c.character)),
    unresolved,
    sources: compiled.sources,
    config: { file: cfg.configured ? 'config/knowledge.yaml' : 'defaults', sources: cfg.sources },
    interpretation: 'Only explicit statements in the fixed grammar are returned ("X knows/does not know S.", "X witnessed/was told/remembers S.", "Only A and B witnessed S."). Absence of a statement is not proof a character does not know something; relationship, proximity or a special bond never transmits knowledge by itself.',
  };
}
