import { fail } from './errors.mjs';
import { parseYaml } from './config-yaml.mjs';

export const MODES = ['roleplay', 'guided'];

const DEFAULTS = { pov: [], tense: 'past', person: 'third', passage_words: [150, 400], chapter_dir: 'chapters' };

function guidedConfig(raw) {
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) fail('CONFIG_INVALID', 'story.yaml: guided must be a map.');
  const g = { ...DEFAULTS, ...(raw ?? {}) };
  for (const k of Object.keys(g)) if (!(k in DEFAULTS)) fail('CONFIG_INVALID', `story.yaml: unknown guided field ${k}.`);
  if (g.pov === null) g.pov = [];
  if (!Array.isArray(g.pov) || !g.pov.every((p) => typeof p === 'string' && p)) fail('CONFIG_INVALID', 'story.yaml: guided.pov must be a list of names.');
  if (!['past', 'present'].includes(g.tense)) fail('CONFIG_INVALID', 'story.yaml: guided.tense must be past or present.');
  if (!['first', 'third'].includes(g.person)) fail('CONFIG_INVALID', 'story.yaml: guided.person must be first or third.');
  const w = g.passage_words;
  if (!Array.isArray(w) || w.length !== 2 || !w.every((n) => Number.isInteger(n) && n > 0) || w[0] > w[1]) {
    fail('CONFIG_INVALID', 'story.yaml: guided.passage_words must be [min, max] positive integers with min <= max.');
  }
  const d = g.chapter_dir;
  if (typeof d !== 'string' || !d || d.startsWith('/') || d.includes('\\') || d.split('/').some((s) => s === '..' || s === '' || s === '.')) {
    fail('CONFIG_INVALID', 'story.yaml: guided.chapter_dir must be a relative path inside the repo.');
  }
  return { pov: g.pov, tense: g.tense, person: g.person, passage_words: [w[0], w[1]], chapter_dir: d };
}

/** Read the story mode from story.yaml at the snapshot. Missing or unparseable file means roleplay. */
export async function loadMode(snapshot) {
  const file = await snapshot.optional('story.yaml');
  if (!file) return { mode: 'roleplay', guided: null, warnings: [] };
  let doc;
  try {
    doc = parseYaml(file.text, 'story.yaml');
  } catch (e) {
    return { mode: 'roleplay', guided: null, warnings: [`story.yaml could not be parsed (${e.message}); treating the story as roleplay.`] };
  }
  const mode = doc.mode ?? 'roleplay';
  if (!MODES.includes(mode)) fail('CONFIG_INVALID', `story.yaml: mode must be one of ${MODES.join(', ')}.`);
  return { mode, guided: mode === 'guided' ? guidedConfig(doc.guided) : null, warnings: [] };
}

export function requireGuided(info, tool) {
  if (info.mode !== 'guided') fail('WRONG_MODE', `${tool} is only available when story.yaml sets mode: guided.`);
}
