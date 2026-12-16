import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { parseYaml } from '../src/config-yaml.mjs';
import { activeLines, parseStatement } from '../src/knowledge.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read' };
const CHARS = 'characters:\n  - id: CHR-ada\n    name: Ada Vale\n    aliases: [Ada]\n  - id: CHR-bram\n    name: Bram\n    aliases: [Captain Grey]\n  - id: CHR-cole\n    name: Cole\n    aliases: []\n';
const KNOW = `# Knowledge

Ada Vale knows the lamp is cracked.
Bram does not know the lamp is cracked.
**Bram** does not know where the brass key is hidden.
Ada Vale witnessed the storm of the third night.
Only Ada Vale and Cole witnessed the storm of the third night.
Cole was told the harbour master took a bribe.
Bram cannot remember the winter before the wreck.

## Superseded notes
Bram knows the brass key is hidden under the stove.

\`\`\`
Bram knows the fenced thing.
\`\`\`

> Bram knows the quoted thing.
`;
const VOICE = `voice:
  characters:
    Ada:
      marker: "🦋"
      banned_phrases: [whatever]
    Bram:
      no_marker: true
      swears: false
  aliases:
    Captain Grey: Bram
  leak_terms: ["Bram Vale"]
`;
const FILE_SET = () => ({
  ...FILES,
  'canons/MAIN/registry/characters.yaml': CHARS,
  'canons/MAIN/07a_Communication_and_Knowledge_Invariants.md': KNOW,
  'config/voice.yaml': VOICE,
  'config/knowledge.yaml': 'knowledge:\n  player_characters: [Cole]\n',
});
const call = async (files, name, args = {}) => {
  const g = fakeGithub(files);
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { env: ENV, fetcher: g.fetcher });
  return { v: r.result.structuredContent, g };
};

test('config reader: nesting, lists of maps, flow, comments, and refusals', () => {
  assert.deepEqual(parseYaml('a:\n  b: [1, "x y"]\n  c:\n    - d: 1\n      e: 2\n    - plain\n# c\nf: null\n'), { a: { b: [1, 'x y'], c: [{ d: 1, e: 2 }, 'plain'] }, f: null });
  assert.deepEqual(parseYaml('k:\n- a\n- b\n'), { k: ['a', 'b'] });
  assert.deepEqual(parseYaml(''), {});
  assert.throws(() => parseYaml('a: &x 1\n'), { code: 'CONFIG_UNSUPPORTED' });
  assert.throws(() => parseYaml('a: 1\na: 2\n'), { code: 'CONFIG_UNSUPPORTED' });
  assert.throws(() => parseYaml('a:\n    b: 1\n  c: 2\n'), { code: 'CONFIG_UNSUPPORTED' });
});

test('statement grammar and heading/fence/quote filtering', () => {
  const names = ['Ada Vale', 'Bram', 'Cole'];
  assert.deepEqual(parseStatement('Bram does not know the key.', names)[0], { character: 'Bram', statement: 'the key', dimension: 'knowledge', state: 'UNKNOWN', route: 'EXPLICIT_KNOWLEDGE' });
  assert.equal(parseStatement('- **Ada Vale** now knows it.', names)[0].state, 'KNOWN');
  assert.deepEqual(parseStatement('Ada Vale remembers the fire.', names).map((r) => r.dimension), ['memory', 'knowledge']);
  assert.deepEqual(parseStatement('Bram cannot remember the fire.', names).map((r) => [r.dimension, r.state]), [['memory', 'UNKNOWN']]);
  const only = parseStatement('Only Ada Vale and Cole witnessed the storm.', names);
  assert.deepEqual(only.map((r) => [r.character, r.state]), [['Ada Vale', 'KNOWN'], ['Bram', 'UNKNOWN'], ['Cole', 'KNOWN']]);
  assert.deepEqual(parseStatement('Only Ada Vale and Zed witnessed the storm.', names), []);
  assert.deepEqual(parseStatement('Bram likes tea.', names), []);
  const kept = activeLines(KNOW, ['superseded']).map((l) => l.line).join('\n');
  assert.ok(!kept.includes('stove') && !kept.includes('fenced') && !kept.includes('quoted'));
});

test('get_knowledge_context returns cited facts for the people present, with conflicts', async () => {
  const { v } = await call(FILE_SET(), 'get_knowledge_context');
  assert.equal(v.status, 'FOUND');
  assert.deepEqual(v.characters, ['Ada Vale', 'Bram']);
  const bram = v.facts.filter((f) => f.character === 'Bram');
  assert.deepEqual(bram.map((f) => [f.statement, f.state]).sort(), [
    ['the lamp is cracked', 'UNKNOWN'],
    ['the storm of the third night', 'UNKNOWN'], ['the winter before the wreck', 'UNKNOWN'], ['where the brass key is hidden', 'UNKNOWN'],
  ].sort());
  assert.ok(v.facts.every((f) => f.evidence.path.startsWith('canons/MAIN/') && f.evidence.line > 0));
  assert.ok(!v.facts.some((f) => f.character === 'Cole'), 'only the scene cast by default');
  assert.deepEqual(v.conflicts, [], 'the superseded section is ignored, so no false conflict');
  assert.equal((await call(FILE_SET(), 'get_knowledge_context', { characters: ['cole', 'Nobody'] })).v.facts.length, 2);
  const topic = (await call(FILE_SET(), 'get_knowledge_context', { topic: 'brass key' })).v;
  assert.deepEqual(topic.facts.map((f) => f.statement), ['where the brass key is hidden']);
  const f = FILE_SET();
  f['canons/MAIN/01_Character_Bible.md'] += '\nBram knows the lamp is cracked.\n';
  const c = (await call(f, 'get_knowledge_context')).v.conflicts;
  assert.equal(c.length, 1);
  assert.equal(c[0].facts.length, 2);
});

test('validate_draft: voice, alias, player agency and knowledge leakage', async () => {
  const run = async (draft, extra = {}, files = FILE_SET()) => (await call(files, 'validate_draft', { draft, ...extra })).v;
  const codes = (v) => v.issues.map((i) => i.code).sort();

  const clean = await run('Ada Vale wiped the glass.\n\n> 🦋 **Ada:** The lamp will hold.');
  assert.equal(clean.disposition, 'PASS_BOUNDED');
  assert.equal(clean.coverage.semantic_review, 'NOT_PERFORMED');

  assert.deepEqual(codes(await run('> 🌊 **Ada:** Whatever you say.')), ['VOICE_BANNED_PHRASE', 'VOICE_MARKER']);
  assert.deepEqual(codes(await run('> 🐺 **Bram:** Fine.')), ['VOICE_MARKER']);
  assert.deepEqual(codes(await run('Bram: Damn it all.')), ['VOICE_PROFANITY']);
  assert.deepEqual(codes(await run('Cole: I will go.')), ['PLAYER_AGENCY']);
  assert.equal((await run('((Cole: ooc aside))\nAda Vale nodded.')).disposition, 'PASS_BOUNDED', 'out-of-character text is ignored');

  const leak = await run('Captain Grey: Call me Bram Vale, then.');
  assert.deepEqual(codes(leak), ['ALIAS_LEAK']);
  assert.equal((await run('Bram: Call me Bram Vale, then.')).disposition, 'PASS_BOUNDED', 'no alias in play, no leak');
  assert.deepEqual(codes(await run('Bram: Call me Bram Vale.', { recent_context: 'He gave his name as Captain Grey.' })), ['ALIAS_LEAK']);

  const spoken = await run('Bram: The brass key is hidden under the stove.');
  assert.deepEqual(codes(spoken), ['KNOWLEDGE_LEAK']);
  assert.equal(spoken.issues[0].disposition, 'BLOCK');
  assert.equal(spoken.issues[0].authority.path, 'canons/MAIN/07a_Communication_and_Knowledge_Invariants.md');
  const narrated = await run('Bram turned the brass key over, sure where it was hidden all along.');
  assert.equal(narrated.disposition, 'REVIEW');
  assert.equal(narrated.issues[0].code, 'KNOWLEDGE_LEAK');
  assert.equal((await run('Bram looked at the brass lamp.')).disposition, 'PASS_BOUNDED');
  assert.equal((await run('Ada Vale knows where the brass key is hidden.')).disposition, 'PASS_BOUNDED', 'a different character');
});

test('without config files the tools still run on defaults, and bad config fails closed', async () => {
  const bare = { ...FILES, 'canons/MAIN/registry/characters.yaml': CHARS };
  const { v } = await call(bare, 'validate_draft', { draft: 'Ada Vale nodded.' });
  assert.equal(v.disposition, 'PASS_BOUNDED');
  assert.deepEqual(v.coverage.config, { voice: 'none', knowledge: 'defaults' });
  const empty = await call(FILES, 'get_knowledge_context');
  assert.equal(empty.v.status, 'NONE_RECORDED');
  const badVoice = await call({ ...FILE_SET(), 'config/voice.yaml': 'voice:\n  characters:\n    Ada:\n      colour: red\n' }, 'validate_draft', { draft: 'x' });
  assert.equal(badVoice.v.code, 'CONFIG_INVALID');
  const badYaml = await call({ ...FILE_SET(), 'config/knowledge.yaml': 'knowledge: &a\n' }, 'validate_draft', { draft: 'x' });
  assert.equal(badYaml.v.code, 'CONFIG_UNSUPPORTED');
  assert.ok(badVoice.g.calls.every((c) => c.init.method === 'GET'));
});
