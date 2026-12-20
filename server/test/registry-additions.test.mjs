import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { appendYaml, renderLookup, resolveAdditions, slug } from '../src/registry-additions.mjs';
import { parseRegistryList } from '../src/registry-yaml.mjs';
import { FILES, STATE, fakeGithub } from './fake-github.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const ID = `MN-CP-${today}-002`;
const CAP = 'CAP-MN-20260101-000001';
const REG = 'canons/MAIN/registry';
const call = async (g, name, args) => (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { env: ENV, fetcher: g.fetcher })).result.structuredContent;
const entry = { title: 'Harbour', summary: 'Ada met Corin at the café.' };
const NEW_PLACE = [
  { find: '**Location:** Lighthouse Kitchen.', replace: '**Location:** Salt Cellar Café.' },
  { find: '**Present:** Ada Vale and Bram.', replace: '**Present:** Ada and Corin.' },
];
const ADDITIONS = {
  locations: [
    { name: 'Harbour Town', kind: 'city', note: 'Below the lighthouse.' },
    { name: 'Salt Cellar Café', aliases: ['the café'], parent: 'LOC-harbour-town', kind: 'building' },
  ],
  characters: [{ name: 'Corin Dahl', aliases: ['Corin'] }],
};

// A small canon whose generated files are Python's own output (no PyYAML needed to read them).
const LOCS = 'locations:\n  - id: LOC-kitchen\n    name: Lighthouse Kitchen\n    aliases: [the kitchen]\n    parent: null\n    kind: place\n    status: established\n    source: t\n    note: "café"\n  - {id: LOC-lamp-room, name: Lamp Room, aliases: [], parent: null, kind: place, status: established, source: t, note: ""}\n';
const CHARS = 'characters:\n  - id: CHR-ada\n    name: Ada Vale\n    aliases: [Ada]\n    sheet: null\n  - id: CHR-bram\n    name: Bram\n    aliases: []\n    sheet: null\n';
const BLOCK = '\n**Scene IDs** (generated from `registry/` by `control/tools/scene_registry.py --write`; edit the registry and the state lines, not this block):\n\n```yaml\nscene:\n  checkpoint: MN-CP-20260101-001\n  location_id: LOC-kitchen\n  present: [CHR-ada, CHR-bram]\n  endpoint: TX-MN-20260101-001#0007\n```\n';
function bundleOf(locs, chars, scene) {
  const byId = new Map(locs.map((l) => [l.id, l]));
  const path = (id) => { const p = []; while (id && byId.has(id)) { p.unshift(byId.get(id).name); id = byId.get(id).parent; } return p.join(' > '); };
  const data = { schema: 'storyweave-scene-registry/v1', canon: 'MAIN', scene, locations: locs.map((l) => ({ ...l, path: path(l.id) })), characters: chars.map(({ id, name, aliases, sheet }) => ({ id, name, aliases, sheet })) };
  return JSON.stringify(data, null, 2) + '\n';
}
function canonFiles() {
  const locs = parseRegistryList(LOCS, 'locations', 'l'), chars = parseRegistryList(CHARS, 'characters', 'c');
  const bundle = bundleOf(locs, chars, { checkpoint: 'MN-CP-20260101-001', location_id: 'LOC-kitchen', present: ['CHR-ada', 'CHR-bram'], endpoint: 'TX-MN-20260101-001#0007' });
  return {
    ...FILES,
    'canons/MAIN/00_CURRENT_STATE.md': STATE + BLOCK,
    'canons/MAIN/01_Character_Bible.md': '# Bible\n',
    [`${REG}/locations.yaml`]: LOCS,
    [`${REG}/characters.yaml`]: CHARS,
    [`${REG}/registry.json`]: bundle,
    [`${REG}/LOCATION_LOOKUP.md`]: renderLookup(JSON.parse(bundle).locations),
  };
}
const edits = (extra = NEW_PLACE) => [
  { find: '`MN-CP-20260101-001` — the kitchen', replace: `\`${ID}\` — the café` },
  { find: '`TX-MN-20260101-001` msg 0007', replace: `\`${CAP}\` msg 0004` },
  ...extra,
];
const prepare = (g, over = {}) => call(g, 'prepare_checkpoint', { capture_id: CAP, scene: 'Harbour', state_edits: edits(), entry, registry_additions: ADDITIONS, ...over });

test('a new place and person are registered in the same atomic, verified checkpoint commit', async () => {
  const g = fakeGithub(canonFiles());
  const prep = await prepare(g);
  assert.equal(prep.status, 'PREPARED', JSON.stringify(prep));
  assert.deepEqual(prep.review.scene_ids_block, { checkpoint: ID, location_id: 'LOC-salt-cellar-cafe', present: ['CHR-ada', 'CHR-corin-dahl'], endpoint: `${CAP}#0004` });
  assert.deepEqual(prep.review.registry_additions.locations.map((l) => [l.id, l.parent, l.status, l.source]), [
    ['LOC-harbour-town', null, 'established', `Checkpoint ${ID}`], ['LOC-salt-cellar-cafe', 'LOC-harbour-town', 'established', `Checkpoint ${ID}`]]);
  assert.deepEqual(prep.review.files_changed, ['canons/MAIN/00_CURRENT_STATE.md', 'canons/MAIN/11_LIVE_SESSION_LEDGER.md',
    `${REG}/locations.yaml`, `${REG}/characters.yaml`, `${REG}/registry.json`, `${REG}/LOCATION_LOOKUP.md`]);
  assert.ok(g.calls.every((c) => c.init.method === 'GET'), 'prepare writes nothing');

  const v = await call(g, 'save_checkpoint', { plan_token: prep.plan_token });
  assert.equal(v.status, 'SAVED', JSON.stringify(v));
  assert.equal(v.verified, true);
  assert.equal(g.git.refUpdates.length, 1, 'one commit');
  assert.equal(g.git.refUpdates[0].paths.length, 6);
  assert.equal(g.git.refUpdates[0].force, false);

  const locs = parseRegistryList(g.files[`${REG}/locations.yaml`], 'locations', 'l');
  assert.deepEqual(locs.map((l) => l.id), ['LOC-kitchen', 'LOC-lamp-room', 'LOC-harbour-town', 'LOC-salt-cellar-cafe']);
  assert.ok(g.files[`${REG}/locations.yaml`].startsWith(LOCS), 'existing entries untouched');
  assert.ok(g.files[`${REG}/characters.yaml`].startsWith(CHARS));
  const bundle = JSON.parse(g.files[`${REG}/registry.json`]);
  assert.equal(bundle.locations.at(-1).path, 'Harbour Town > Salt Cellar Café');
  assert.deepEqual(bundle.characters.at(-1), { id: 'CHR-corin-dahl', name: 'Corin Dahl', aliases: ['Corin'], sheet: null });
  assert.equal(bundle.scene.location_id, 'LOC-salt-cellar-cafe');
  assert.match(g.files[`${REG}/LOCATION_LOOKUP.md`], /\| `LOC-salt-cellar-cafe` \| Salt Cellar Café \| the café \| Harbour Town > Salt Cellar Café \| building \| established \| Checkpoint MN-CP-\d{8}-002 \|/);
  assert.match(g.files['canons/MAIN/00_CURRENT_STATE.md'], /location_id: LOC-salt-cellar-cafe\n  present: \[CHR-ada, CHR-corin-dahl\]/);
  assert.equal((await call(g, 'save_checkpoint', { plan_token: prep.plan_token })).status, 'ALREADY_SAVED');
});

test('additions are refused before anything is written when they clash or point nowhere', async () => {
  const cases = [
    [{ locations: [{ name: 'Attic', aliases: ['the kitchen'] }] }, 'REGISTRY_NAME_TAKEN'],
    [{ characters: [{ name: 'Ada' }] }, 'REGISTRY_NAME_TAKEN'],
    [{ characters: [{ name: 'Corin' }, { name: 'Corin Dahl', aliases: ['Corin'] }] }, 'REGISTRY_NAME_TAKEN'],
    [{ locations: [{ name: 'Kitchen 2', id: 'LOC-kitchen' }] }, 'REGISTRY_ID_TAKEN'],
    [{ locations: [{ name: 'Attic', parent: 'LOC-nowhere' }] }, 'REGISTRY_ADDITION_INVALID'],
    [{ locations: [{ name: 'Cellar', parent: 'LOC-attic' }, { name: 'Attic' }] }, 'REGISTRY_ADDITION_INVALID'],
    [{ characters: [{ name: 'Corin', sheet: 'missing.md' }] }, 'REGISTRY_ADDITION_INVALID'],
    [{ characters: [{ name: 'Corin', sheet: '../control/x.md' }] }, 'REGISTRY_ADDITION_INVALID'],
    [{ locations: [{ name: 'A | B' }] }, 'REGISTRY_ADDITION_INVALID'],
    [{ locations: [{ name: '???' }] }, 'REGISTRY_ADDITION_INVALID'],
    [{ locations: [{ name: 'Attic', status: 'canon' }] }, 'ARGUMENT_INVALID'],
    [{ locations: [{ name: 'Attic', extra: 1 }] }, 'ARGUMENT_INVALID'],
  ];
  for (const [registry_additions, code] of cases) {
    const g = fakeGithub(canonFiles());
    const v = await prepare(g, { registry_additions, state_edits: edits([]) });
    assert.equal(v.code, code, `${JSON.stringify(registry_additions)} -> ${JSON.stringify(v)}`);
    assert.ok(g.calls.every((c) => c.init.method === 'GET'));
  }
  const ok = await prepare(fakeGithub(canonFiles()), { registry_additions: { characters: [{ name: 'Corin', sheet: '01_Character_Bible.md' }] }, state_edits: edits([]) });
  assert.equal(ok.status, 'PREPARED', JSON.stringify(ok));
  assert.deepEqual(ok.review.files_changed.slice(2), [`${REG}/characters.yaml`, `${REG}/registry.json`], 'no location added: lookup untouched');
});

test('a stale generated registry is refused rather than overwritten', async () => {
  const lookup = canonFiles();
  lookup[`${REG}/LOCATION_LOOKUP.md`] += '| hand edit |\n';
  assert.equal((await prepare(fakeGithub(lookup))).code, 'REGISTRY_STALE');
  const bundle = canonFiles();
  bundle[`${REG}/characters.yaml`] += '  - id: CHR-zed\n    name: Zed\n    aliases: []\n    sheet: null\n';
  assert.equal((await prepare(fakeGithub(bundle))).code, 'REGISTRY_STALE');
  const none = canonFiles();
  delete none[`${REG}/registry.json`];
  assert.equal((await prepare(fakeGithub(none))).code, 'REGISTRY_STALE');
});

test('without additions an unknown place still fails, and says how to register it', async () => {
  const v = await call(fakeGithub(canonFiles()), 'prepare_checkpoint', { capture_id: CAP, scene: 'Harbour', state_edits: edits(), entry });
  assert.equal(v.code, 'SCENE_UNRESOLVED');
  assert.match(v.message, /registry_additions\.locations/);
  const empty = await prepare(fakeGithub(canonFiles()), { registry_additions: { locations: [], characters: [] }, state_edits: edits([]) });
  assert.equal(empty.status, 'PREPARED');
  assert.equal(empty.review.registry_additions, undefined);
});

test('a registry edit landing between prepare and save is a conflict; nothing is written', async () => {
  const g = fakeGithub(canonFiles());
  const prep = await prepare(g);
  g.files[`${REG}/locations.yaml`] = LOCS + '  - {id: LOC-attic, name: Attic, aliases: [], parent: null, kind: place, status: established, source: t, note: ""}\n';
  g.advance();
  const v = await call(g, 'save_checkpoint', { plan_token: prep.plan_token });
  assert.equal(v.code, 'CHECKPOINT_CONFLICT', JSON.stringify(v));
  assert.equal(g.git.refUpdates.length, 0);
});

test('helpers: ids from names, YAML appended in the file\'s own style', () => {
  assert.equal(slug('Salt Cellar Café'), 'salt-cellar-cafe');
  assert.equal(slug("T3-R8's  Bay!"), 't3-r8-s-bay');
  const loc = { id: 'LOC-x', name: 'Quote "here"', aliases: ["it's"], parent: null, kind: 'place', status: 'established', source: 's', note: '' };
  for (const [file, expectIndent] of [['locations: []\n', 2], ['locations:\n- id: LOC-a\n  name: A\n', 0], ['# head\nlocations:\n    - {id: LOC-a, name: A}\n# tail', 4]]) {
    const out = appendYaml(file, 'locations', [loc], 'l.yaml');
    assert.deepEqual(parseRegistryList(out, 'locations', 'l.yaml').at(-1), loc);
    assert.match(out, new RegExp(`^ {${expectIndent}}- id: LOC-x$`, 'm'));
  }
  const reg = { locations: [], characters: [] };
  assert.equal(resolveAdditions({}, reg, { source: 's', sheetExists: () => false }), null);
});

test('saved registry files are exactly what scene_registry.py --write produces, and pass --check', { skip: spawnSync('python3', ['-c', 'import yaml']).status !== 0 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'sw-reg-'));
  const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const py = (...a) => { const r = spawnSync('python3', a, { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  for (const d of ['control', 'templates', 'scripts']) cpSync(join(REPO, d), join(root, d), { recursive: true, filter: (s) => !s.includes('__pycache__') });
  cpSync(join(REPO, 'tests/fixtures/story.yaml'), join(root, 'story.yaml'));
  mkdirSync(join(root, 'canons'));
  py('scripts/init_canon.py', 'MAIN', '--prefix', 'MN', '--root', '.');
  const canon = join(root, 'canons/MAIN');
  writeFileSync(join(canon, 'registry/locations.yaml'), LOCS);
  writeFileSync(join(canon, 'registry/characters.yaml'), CHARS);
  const stateFile = join(canon, '00_CURRENT_STATE.md');
  let st = readFileSync(stateFile, 'utf8');
  st = st.replace(/^\*\*Current checkpoint:\*\*.*$/m, '**Current checkpoint:** `MN-CP-20260101-001` — the kitchen')
    .replace(/^\*\*Saved endpoint:\*\*.*$/m, '**Saved endpoint:** `TX-MN-20260101-001` msg 0007')
    .replace(/^\*\*Location:\*\*.*$/m, '**Location:** Lighthouse Kitchen.').replace(/^\*\*Present:\*\*.*$/m, '**Present:** Ada Vale and Bram.');
  writeFileSync(stateFile, st);
  py('control/tools/scene_registry.py', '--write', '--canon', 'MAIN', '--root', '.');

  const files = {};
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== '__pycache__') walk(p); } else files[p.slice(root.length + 1)] = readFileSync(p, 'utf8'); } };
  walk(join(root, 'control')); walk(join(root, 'canons'));
  files[`canons/MAIN/transcripts/live/captures/${CAP}.md`] = FILES[`canons/MAIN/transcripts/live/captures/${CAP}.md`];
  const g = fakeGithub(files);
  const prep = await prepare(g, { registry_additions: { ...ADDITIONS, characters: [{ name: 'Corin Dahl', aliases: ['Corin'], sheet: '01_Character_Bible.md' }] } });
  assert.equal(prep.status, 'PREPARED', JSON.stringify(prep));
  assert.equal((await call(g, 'save_checkpoint', { plan_token: prep.plan_token })).status, 'SAVED');

  const touched = ['00_CURRENT_STATE.md', 'registry/locations.yaml', 'registry/characters.yaml', 'registry/registry.json', 'registry/LOCATION_LOOKUP.md'];
  for (const f of touched) writeFileSync(join(canon, f), g.files[`canons/MAIN/${f}`]);
  assert.match(py('control/tools/scene_registry.py', '--check', '--canon', 'MAIN', '--root', '.'), /0 error\(s\)/);
  py('control/tools/scene_registry.py', '--write', '--canon', 'MAIN', '--root', '.');
  for (const f of touched) assert.equal(readFileSync(join(canon, f), 'utf8'), g.files[`canons/MAIN/${f}`], `${f} differs from scene_registry.py --write`);
});
