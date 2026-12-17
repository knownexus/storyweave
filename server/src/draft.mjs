import { parseYaml } from './config-yaml.mjs';
import { compileKnowledge, loadCast, loadKnowledgeConfig } from './knowledge.mjs';
import { norm } from './registry-yaml.mjs';
import { openCanon } from './scene.mjs';
import { tokens } from './search.mjs';
import { fail } from './errors.mjs';
import { loadMode } from './mode.mjs';

const SWEAR = /\b(fuck\w*|shit\w*|bastard\w*|bollocks|damn\w*|arsehole\w*|piss(?:ed|ing)?)\b/i;
const SPOKEN = /^(?!>)\s*\**([A-Z][\w'-]*(?: [A-Z][\w'-]*)?)\**:\**\s+(.+)$/;
const CHANNEL = /^>\s*(?:(\S+)\s+)?\*\*([^*:]+):\*\*\s*(.*)$/;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (phrase, flags = 'i') => new RegExp(`(?<![\\p{L}\\p{N}_])${escape(phrase)}(?![\\p{L}\\p{N}_])`, `u${flags}`);

export const CHECKS = ['voice marker', 'banned phrases', 'profanity rules', 'alias leaks', 'player-character agency', 'knowledge leakage (bounded)'];
const GUIDED_CHECKS = CHECKS.filter((c) => c !== 'player-character agency');

/** config/voice.yaml (optional), validated the way transcript_voice_lint.py validates it. */
export async function loadVoice(snapshot) {
  const file = await snapshot.optional('config/voice.yaml');
  const section = (file ? parseYaml(file.text, 'config/voice.yaml')?.voice : null) ?? {};
  const bad = (m) => fail('CONFIG_INVALID', `config/voice.yaml: ${m}`);
  const characters = section.characters ?? {};
  if (typeof characters !== 'object' || Array.isArray(characters)) bad('voice.characters must be a mapping');
  for (const [name, rules] of Object.entries(characters)) {
    const r = rules ?? {};
    const extra = Object.keys(r).filter((k) => !['marker', 'no_marker', 'swears', 'banned_phrases'].includes(k));
    if (extra.length) bad(`${name}: unknown rule ${extra.join(', ')}`);
  }
  const terms = section.leak_terms ?? [];
  if (!Array.isArray(terms) || terms.some((t) => typeof t !== 'string')) bad('voice.leak_terms must be a list of strings');
  return { characters, aliases: section.aliases ?? {}, leakTerms: terms, configured: !!file };
}

/** Strip ((out-of-character)) text and fenced code, keeping line structure. */
function storyText(text) {
  let fenced = false;
  return text.split(/\r?\n/).map((l) => {
    if (/^\s*```/.test(l)) { fenced = !fenced; return ''; }
    return fenced ? '' : l.replace(/\(\(.*?\)\)/g, '');
  }).join('\n');
}

function dialogue(text, aliases) {
  const out = [];
  storyText(text).split('\n').forEach((raw, i) => {
    const line = raw.trim();
    const c = CHANNEL.exec(line);
    if (c) { const said = c[2].trim(); out.push({ line: i + 1, speaker: aliases[said] ?? said, said, text: c[3], marker: c[1] ?? '' }); return; }
    const s = SPOKEN.exec(line);
    if (s && !/^(note|system)/i.test(s[1])) out.push({ line: i + 1, speaker: aliases[s[1]] ?? s[1], said: s[1], text: s[2], marker: null });
  });
  return out;
}

export function evaluateDraft({ draft, recentContext = '', voice, knowledge, cfg, cast, characters = null, mode = 'roleplay' }) {
  const issues = [];
  const add = (code, disposition, message, extra = {}) => issues.push({ code, disposition, message, ...extra });
  const lines = dialogue(draft, voice.aliases);
  const playerNames = new Set(cfg.playerCharacters.map((n) => norm(n)));

  for (const ln of lines) {
    const rules = voice.characters[ln.speaker] ?? null;
    if (mode !== 'guided' && (playerNames.has(norm(ln.speaker)) || playerNames.has(norm(ln.said)))) {
      add('PLAYER_AGENCY', 'BLOCK', `The draft speaks for ${ln.speaker}, a character the owner plays.`, { line: ln.line, excerpt: ln.text.slice(0, 160) });
    }
    if (rules && ln.marker !== null) {
      if (rules.marker && ln.marker !== rules.marker) add('VOICE_MARKER', 'BLOCK', `${ln.said}'s line uses ${ln.marker || 'no icon'}; config/voice.yaml says ${rules.marker}.`, { line: ln.line });
      else if (rules.no_marker && ln.marker) add('VOICE_MARKER', 'BLOCK', `${ln.said}'s line uses ${ln.marker}; no icon is established.`, { line: ln.line });
    }
    if (rules) {
      for (const phrase of rules.banned_phrases ?? []) {
        if (word(phrase).test(ln.text)) add('VOICE_BANNED_PHRASE', 'BLOCK', `${ln.speaker} uses the banned phrase "${phrase}".`, { line: ln.line });
      }
      if (rules.swears === false && SWEAR.test(ln.text)) add('VOICE_PROFANITY', 'BLOCK', `${ln.speaker} swears; config/voice.yaml says swears: false.`, { line: ln.line });
    }
  }
  const aliasNames = Object.keys(voice.aliases);
  const aliasInPlay = aliasNames.some((a) => word(a, '').test(`${recentContext}\n${draft}`));
  if (aliasInPlay) {
    for (const ln of lines.filter((l) => l.marker === null)) {
      for (const term of voice.leakTerms) if (word(term).test(ln.text)) add('ALIAS_LEAK', 'BLOCK', `"${term}" is said aloud in a scene where an alias is in play.`, { line: ln.line, speaker: ln.speaker });
    }
  }

  // Knowledge leakage is bounded: a character who is recorded as NOT knowing something, appearing in a
  // paragraph that repeats most of that statement's content words. A labelled line from them is a firmer hit.
  const watched = (characters ?? cast.present.map((c) => c.name));
  const unknown = knowledge.facts.filter((f) => f.state === 'UNKNOWN' && watched.includes(f.character));
  const paragraphs = storyText(draft).split(/\n\s*\n/);
  for (const f of unknown) {
    const need = tokens(f.statement);
    if (need.length < 2) continue;
    const c = cast.characters.find((x) => x.name === f.character);
    const labels = [f.character, ...(c?.aliases ?? [])];
    for (const para of paragraphs) {
      if (!labels.some((l) => word(l).test(para))) continue;
      const have = new Set(tokens(para));
      const hits = need.filter((t) => have.has(t));
      if (hits.length < Math.max(2, Math.ceil(need.length * 0.6))) continue;
      const spoken = dialogue(para, voice.aliases).some((d) => labels.includes(d.speaker) || labels.includes(d.said));
      add('KNOWLEDGE_LEAK', spoken ? 'BLOCK' : 'REVIEW',
        `${f.character} is recorded as not knowing "${f.statement}" (${f.dimension}) but the draft repeats most of it near their name.`,
        { character: f.character, statement: f.statement, matched_terms: hits, excerpt: para.trim().slice(0, 200), authority: f.evidence });
      break;
    }
  }
  const disposition = issues.some((i) => i.disposition === 'BLOCK') ? 'BLOCK' : issues.length ? 'REVIEW' : 'PASS_BOUNDED';
  return {
    disposition,
    issues,
    coverage: {
      checks_run: mode === 'guided' ? GUIDED_CHECKS : CHECKS,
      config: { voice: voice.configured ? 'config/voice.yaml' : 'none', knowledge: cfg.configured ? 'config/knowledge.yaml' : 'defaults' },
      knowledge_facts_considered: knowledge.facts.length,
      knowledge_conflicts: knowledge.conflicts.length,
      semantic_review: 'NOT_PERFORMED',
    },
    note: 'These are bounded, rule-based checks. PASS_BOUNDED means none of them fired, not that the draft is consistent with canon: you still review it against the opened evidence (relationships, secrets, timeline, mechanics, new inventions). BLOCK findings come from explicit config or canon statements and need a revision; REVIEW findings are prompts for your judgment.',
  };
}

export async function validateDraft(config, fetcher, args) {
  const { snapshot, canon } = await openCanon(config, fetcher, args);
  const { mode } = await loadMode(snapshot);
  const cfg = await loadKnowledgeConfig(snapshot), voice = await loadVoice(snapshot), cast = await loadCast(snapshot, canon);
  const compiled = await compileKnowledge(snapshot, canon, cfg, cast.characters);
  const asked = args.characters?.length ? args.characters.map((l) => cast.resolve(l)?.name).filter(Boolean) : null;
  const result = evaluateDraft({ draft: args.draft, recentContext: args.recent_context ?? '', voice, knowledge: compiled, cfg, cast, characters: asked, mode });
  return { canon: canon.id, mode, grounding_sha: snapshot.sha, ...result };
}
