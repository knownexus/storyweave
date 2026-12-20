import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { applyEdits, nextCheckpointId, regenerateBlock, sceneBlock, updatedBundle } from '../src/checkpoint.mjs';
import { nameTable, norm, parseRegistryList, presentNames } from '../src/registry-yaml.mjs';
import { FILES, STATE, fakeGithub } from './fake-github.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const ID = `MN-CP-${today}-002`;
const CAP = 'CAP-MN-20260101-000001';
const call = async (g, name, args, env = ENV) => {
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { env, fetcher: g.fetcher });
  return r.result.structuredContent;
};
const edits = (id = ID, msg = '0004') => [
  { find: '`MN-CP-20260101-001` — the kitchen', replace: `\`${id}\` — the kitchen, after dinner` },
  { find: '`TX-MN-20260101-001` msg 0007', replace: `\`${CAP}\` msg ${msg}` },
];
const entry = { title: 'Dinner', summary: 'Ada and Bram ate.', changes: ['Bram stayed the night'], uncertainties: [], targets: ['canons/MAIN/03_Relationship_Map.md'] };
const args = (over = {}) => ({ capture_id: CAP, scene: 'Dinner', state_edits: edits(), entry, ...over });
const fresh = (files = { ...FILES }) => fakeGithub(files);

test('helpers: edits must match exactly once; ids increment from state and ledger', () => {
  assert.equal(applyEdits('a b a', [{ find: 'b', replace: 'c' }]), 'a c a');
  assert.throws(() => applyEdits('a b a', [{ find: 'a', replace: 'x' }]), { code: 'EDIT_NOT_UNIQUE' });
  assert.throws(() => applyEdits('a', [{ find: 'z', replace: 'x' }]), { code: 'EDIT_NOT_UNIQUE' });
  assert.deepEqual(nextCheckpointId('MN', new Date('2026-03-04T00:00:00Z'), 'MN-CP-20260101-009', 'MN-CP-20260202-004'), { id: 'MN-CP-20260304-010', number: 10 });
  assert.equal(sceneBlock(STATE), null);
});

test('prepare is read-only, validates, and returns a signed plan', async () => {
  const g = fresh();
  const v = await call(g, 'prepare_checkpoint', args());
  assert.equal(v.status, 'PREPARED');
  assert.equal(v.checkpoint_id, ID);
  assert.equal(v.capture.messages, 4);
  assert.match(v.review.ledger_append, new RegExp(`## ${ID} — Dinner\\n\\*\\*Status:\\*\\* PENDING`));
  assert.match(v.review.ledger_append, /\*\*Source:\*\* CAP-MN-20260101-000001/);
  assert.ok(g.calls.every((c) => c.init.method === 'GET'), 'prepare never writes');
  assert.ok(!JSON.stringify(v).includes('ghp_'), 'no token in the plan');
});

test('prepare refuses bad input with an actionable code', async () => {
  const g = fresh();
  const code = async (over, env) => (await call(g, 'prepare_checkpoint', args(over), env)).code;
  assert.equal(await code({}, { ...ENV, STORYWEAVE_CHECKPOINT_WRITES: 'disabled' }), 'WRITES_DISABLED');
  assert.equal(await code({ state_edits: edits('MN-CP-20260101-001') }), 'CHECKPOINT_LINE_MISMATCH');
  assert.equal(await code({ state_edits: edits(ID, '0009') }), 'ENDPOINT_MISMATCH');
  assert.equal(await code({ state_edits: edits().slice(0, 1) }), 'ENDPOINT_MISMATCH');
  assert.equal(await code({ state_edits: [{ find: 'nope', replace: 'x' }] }), 'EDIT_NOT_UNIQUE');
  assert.equal(await code({ capture_id: 'CAP-MN-20260101-000009' }), 'CAPTURE_MISSING');
  assert.equal(await code({ entry: { ...entry, summary: 'two\nlines' } }), 'ENTRY_INVALID');
  assert.equal(await code({ entry: { ...entry, targets: ['../x.md'] } }), 'ENTRY_INVALID');
  const guard = [{ find: '**BRANCH GUARD:** MAIN persistent canon only.', replace: '**BRANCH GUARD:** anything.' }, ...edits()];
  assert.equal(await code({ state_edits: guard }), 'PROTECTED_LINE_CHANGED');
  const files = { ...FILES, 'canons/MAIN/transcripts/live/captures/CAP-MN-20260102-000002.md': FILES['canons/MAIN/transcripts/live/captures/CAP-MN-20260101-000001.md'].replace('000001', '000002') };
  assert.equal((await call(fresh(files), 'prepare_checkpoint', args())).code, 'CAPTURE_NOT_LATEST');
});

test('save commits state and ledger atomically on a non-force update and verifies', async () => {
  const g = fresh();
  const { plan_token } = await call(g, 'prepare_checkpoint', args());
  const v = await call(g, 'save_checkpoint', { plan_token });
  assert.equal(v.status, 'SAVED');
  assert.equal(v.verified, true);
  assert.deepEqual(v.files, ['canons/MAIN/00_CURRENT_STATE.md', 'canons/MAIN/11_LIVE_SESSION_LEDGER.md']);
  assert.equal(g.git.refUpdates.length, 1, 'exactly one commit');
  const [u] = g.git.refUpdates;
  assert.equal(u.force, false);
  assert.equal(u.auth, 'Bearer ghp_write');
  assert.deepEqual(u.parents, [g.head === u.sha ? 'a'.repeat(40) : g.head]);
  assert.match(u.message, new RegExp(`^MAIN checkpoint CP002: Dinner\\n\\nIDs: ${ID}, ${CAP}`));
  assert.match(g.files['canons/MAIN/00_CURRENT_STATE.md'], new RegExp(`\\*\\*Current checkpoint:\\*\\* \`${ID}\``));
  assert.match(g.files['canons/MAIN/00_CURRENT_STATE.md'], /BRANCH GUARD:\*\* MAIN persistent canon only\./);
  assert.match(g.files['canons/MAIN/11_LIVE_SESSION_LEDGER.md'], new RegExp(`## ${ID} — Dinner`));
  assert.match(g.files['canons/MAIN/11_LIVE_SESSION_LEDGER.md'], /## MN-SYNC-20260101-001 — first sync/, 'existing ledger kept');
});

test('save is idempotent, and rejects tampered, expired and foreign plans', async () => {
  const g = fresh();
  const { plan_token } = await call(g, 'prepare_checkpoint', args());
  assert.equal((await call(g, 'save_checkpoint', { plan_token })).status, 'SAVED');
  g.git.refUpdates.length = 0;
  assert.equal((await call(g, 'save_checkpoint', { plan_token })).status, 'ALREADY_SAVED');
  assert.equal(g.git.refUpdates.length, 0, 'second save writes nothing');

  const g2 = fresh();
  const t = (await call(g2, 'prepare_checkpoint', args())).plan_token;
  const [payload, sig] = t.split('.');
  const forged = JSON.parse(Buffer.from(payload, 'base64url').toString());
  forged.state.edits[0].replace = 'evil';
  const bad = `${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${sig}`;
  assert.equal((await call(g2, 'save_checkpoint', { plan_token: bad })).code, 'PLAN_INVALID');
  assert.equal((await call(g2, 'save_checkpoint', { plan_token: t }, { ...ENV, GITHUB_WRITE_TOKEN: 'ghp_other' })).code, 'PLAN_INVALID', 'a different server secret cannot open it');
  assert.equal((await call(g2, 'save_checkpoint', { plan_token: t }, { ...ENV, STORYWEAVE_REPO: 'x/y' })).code, 'PLAN_INVALID');
  assert.equal(g2.git.refUpdates.length, 0);

  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 2 * 3600 * 1000;
    assert.equal((await call(g2, 'save_checkpoint', { plan_token: t })).code, 'PLAN_EXPIRED');
  } finally { Date.now = realNow; }
  assert.equal((await call(g2, 'save_checkpoint', { plan_token: t }, { ...ENV, STORYWEAVE_CHECKPOINT_WRITES: 'disabled' })).code, 'WRITES_DISABLED');
});

test('save fails closed when the state moved, the branch advanced, or GitHub denies', async () => {
  const g = fresh();
  const { plan_token } = await call(g, 'prepare_checkpoint', args());
  g.files['canons/MAIN/00_CURRENT_STATE.md'] += '\nExtra line.\n';
  g.advance();
  assert.equal((await call(g, 'save_checkpoint', { plan_token })).code, 'CHECKPOINT_CONFLICT');
  assert.equal(g.git.refUpdates.length, 0);

  const g2 = fresh();
  const t2 = (await call(g2, 'prepare_checkpoint', args())).plan_token;
  g2.git.advanceOnRef = true;
  assert.equal((await call(g2, 'save_checkpoint', { plan_token: t2 })).code, 'CHECKPOINT_CONFLICT');
  assert.equal(g2.files['canons/MAIN/00_CURRENT_STATE.md'], STATE, 'nothing changed');

  const g3 = fresh();
  const t3 = (await call(g3, 'prepare_checkpoint', args())).plan_token;
  g3.git.denyWrite = 403;
  assert.equal((await call(g3, 'save_checkpoint', { plan_token: t3 })).code, 'GITHUB_WRITE_DENIED');
});

const LOCS = 'locations:\n  # comment\n  - id: LOC-kitchen\n    name: Lighthouse Kitchen\n    aliases: ["the kitchen", \'Ada\'\'s kitchen\']\n    parent: null\n  - {id: LOC-lamp-room, name: Lamp Room, aliases: []}\n';
const CHARS = 'characters:\n  - id: CHR-ada\n    name: Ada Vale\n    aliases:\n      - Ada   # short\n      - Miss Vale\n    sheet: null\n  - id: CHR-bram\n    name: Bram\n    aliases: []\n';
const blockOf = (cp, loc, present, ep) => `\n**Scene IDs** (old label):\n\n\`\`\`yaml\nscene:\n  checkpoint: ${cp}\n  location_id: ${loc}\n  present: [${present}]\n  endpoint: ${ep}\n\`\`\`\n`;
const withBlock = () => ({
  ...FILES,
  'canons/MAIN/00_CURRENT_STATE.md': STATE + blockOf('MN-CP-20260101-001', 'LOC-kitchen', 'CHR-ada, CHR-bram', 'TX-MN-20260101-001#0007'),
  'canons/MAIN/registry/locations.yaml': LOCS,
  'canons/MAIN/registry/characters.yaml': CHARS,
});

test('registry reader: block and flow styles, quotes, comments, aliases; refuses what it cannot read', () => {
  const locs = parseRegistryList(LOCS, 'locations', 'l.yaml');
  assert.deepEqual(locs.map((l) => [l.id, l.name, l.aliases]), [['LOC-kitchen', 'Lighthouse Kitchen', ['the kitchen', "Ada's kitchen"]], ['LOC-lamp-room', 'Lamp Room', []]]);
  const chars = parseRegistryList(CHARS, 'characters', 'c.yaml');
  assert.deepEqual(chars[0].aliases, ['Ada', 'Miss Vale']);
  assert.deepEqual(parseRegistryList('characters: []\n', 'characters', 'c.yaml'), []);
  assert.deepEqual(parseRegistryList('', 'characters', 'c.yaml'), []);
  assert.throws(() => parseRegistryList('characters:\n  - id: CHR-x\n    name: &anchor X\n', 'characters', 'c.yaml'), { code: 'REGISTRY_UNSUPPORTED' });
  assert.throws(() => parseRegistryList('characters:\n  - id: CHR-x\n', 'characters', 'c.yaml'), { code: 'REGISTRY_UNSUPPORTED' });
  assert.throws(() => parseRegistryList('people:\n  - id: a\n', 'characters', 'c.yaml'), { code: 'REGISTRY_UNSUPPORTED' });
  assert.equal(norm('  The   Lamp Room. '), 'lamp room');
  assert.equal(norm('Ada’s'), "ada's");
  assert.deepEqual(presentNames('Ada Vale (tired), Bram and Miss Vale'), ['Ada Vale', 'Bram', 'Miss Vale']);
  assert.deepEqual(presentNames('TODO'), []);
  assert.equal(nameTable(chars).get('ada').has('CHR-ada'), true);
});

test('the Scene IDs block is regenerated from the state lines; edits to it are not needed', async () => {
  const files = withBlock();
  assert.deepEqual(sceneBlock(files['canons/MAIN/00_CURRENT_STATE.md']).present, ['CHR-ada', 'CHR-bram']);
  const g = fresh(files);
  const visible = [
    ...edits(),
    { find: '**Location:** Lighthouse Kitchen.', replace: '**Location:** The lamp room.' },
    { find: '**Present:** Ada Vale and Bram.', replace: '**Present:** Miss Vale (tired).' },
  ];
  const prep = await call(g, 'prepare_checkpoint', args({ state_edits: visible }));
  assert.equal(prep.status, 'PREPARED', JSON.stringify(prep));
  assert.deepEqual(prep.review.scene_ids_block, { checkpoint: ID, location_id: 'LOC-lamp-room', present: ['CHR-ada'], endpoint: `${CAP}#0004` });
  assert.deepEqual(prep.review.generated, ['canons/MAIN/registry/registry.json']);
  const v = await call(g, 'save_checkpoint', { plan_token: prep.plan_token });
  assert.equal(v.status, 'SAVED', JSON.stringify(v));
  assert.deepEqual(g.git.refUpdates[0].paths, ['canons/MAIN/00_CURRENT_STATE.md', 'canons/MAIN/11_LIVE_SESSION_LEDGER.md', 'canons/MAIN/registry/registry.json']);
  const state = g.files['canons/MAIN/00_CURRENT_STATE.md'];
  assert.match(state, /\*\*Scene IDs\*\* \(generated from `registry\/` by `control\/tools\/scene_registry\.py --write`; edit the registry and the state lines, not this block\):/, 'label refreshed like --write');
  assert.match(state, new RegExp(`scene:\\n  checkpoint: ${ID}\\n  location_id: LOC-lamp-room\\n  present: \\[CHR-ada\\]\\n  endpoint: ${CAP}#0004\\n`));
  const bundle = JSON.parse(g.files['canons/MAIN/registry/registry.json']);
  assert.deepEqual(bundle.scene, { checkpoint: ID, location_id: 'LOC-lamp-room', present: ['CHR-ada'], endpoint: `${CAP}#0004` });
  assert.ok(g.files['canons/MAIN/registry/registry.json'].endsWith('\n'));
  assert.equal(updatedBundle('{"a":1,"scene":{}}', { checkpoint: 'x', location_id: null, present: [], endpoint: 'y' }).startsWith('{\n  "a": 1,'), true);
});

test('regeneration refuses what scene_registry.py --check would flag, before anything is written', async () => {
  const g = fresh(withBlock());
  const run = (extra) => call(g, 'prepare_checkpoint', args({ state_edits: [...edits(), ...extra] }));
  assert.equal((await run([{ find: '**Location:** Lighthouse Kitchen.', replace: '**Location:** The attic.' }])).code, 'SCENE_UNRESOLVED');
  assert.equal((await run([{ find: '**Present:** Ada Vale and Bram.', replace: '**Present:** Ada Vale and Zed.' }])).code, 'SCENE_UNRESOLVED');
  const dup = withBlock();
  dup['canons/MAIN/registry/characters.yaml'] = CHARS + '  - id: CHR-ada2\n    name: Ada\n    aliases: []\n';
  assert.equal((await call(fresh(dup), 'prepare_checkpoint', args({ state_edits: [...edits(), { find: '**Present:** Ada Vale and Bram.', replace: '**Present:** Ada.' }] }))).code, 'SCENE_UNRESOLVED', 'ambiguous alias');
  const odd = withBlock();
  odd['canons/MAIN/registry/locations.yaml'] = 'locations:\n  - id: LOC-x\n    name: &a X\n';
  assert.equal((await call(fresh(odd), 'prepare_checkpoint', args())).code, 'REGISTRY_UNSUPPORTED');
  assert.ok(g.calls.every((c) => c.init.method === 'GET'));
  assert.throws(() => regenerateBlock(STATE, { locations: [], characters: [] }), { code: 'SCENE_UNRESOLVED' });
});

test('tools list marks prepare read-only and save as a write', async () => {
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { env: ENV, fetcher: fresh().fetcher });
  const by = Object.fromEntries(r.result.tools.map((t) => [t.name, t]));
  assert.equal(by.prepare_checkpoint.annotations.readOnlyHint, true);
  assert.equal(by.save_checkpoint.annotations.readOnlyHint, false);
});

test('the saved registry bundle and state are byte-identical to scene_registry.py --write', { skip: spawnSync('python3', ['-c', 'import yaml']).status !== 0 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'sw-cp-'));
  const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const py = (...a) => { const r = spawnSync('python3', a, { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); };
  for (const d of ['control', 'templates', 'scripts']) cpSync(join(REPO, d), join(root, d), { recursive: true, filter: (s) => !s.includes('__pycache__') });
  cpSync(join(REPO, 'tests/fixtures/story.yaml'), join(root, 'story.yaml'));
  mkdirSync(join(root, 'canons'));
  py('scripts/init_canon.py', 'MAIN', '--prefix', 'MN', '--root', '.');
  const canon = join(root, 'canons/MAIN');
  writeFileSync(join(canon, 'registry/locations.yaml'), 'locations:\n  - {id: LOC-kitchen, name: Lighthouse Kitchen, aliases: [the kitchen], parent: null, kind: place, status: established, source: t, note: "café"}\n  - {id: LOC-lamp-room, name: Lamp Room, aliases: [], parent: null, kind: place, status: established, source: t, note: ""}\n');
  writeFileSync(join(canon, 'registry/characters.yaml'), 'characters:\n  - {id: CHR-ada, name: Ada Vale, aliases: [Ada], sheet: null}\n  - {id: CHR-bram, name: Bram, aliases: [], sheet: null}\n');
  const stateFile = join(canon, '00_CURRENT_STATE.md');
  const lines = { Current: '**Current checkpoint:** `MN-CP-20260101-001` — kitchen', Saved: '**Saved endpoint:** `TX-MN-20260101-001` msg 0007', Loc: '**Location:** Lighthouse Kitchen.', Time: '**Time:** Year 3, Day 4, 09:30', Pres: '**Present:** Ada Vale and Bram.' };
  let st = readFileSync(stateFile, 'utf8');
  st = st.replace(/^\*\*Current checkpoint:\*\*.*$/m, lines.Current).replace(/^\*\*Saved endpoint:\*\*.*$/m, lines.Saved).replace(/^\*\*Location:\*\*.*$/m, lines.Loc).replace(/^\*\*Time:\*\*.*$/m, lines.Time).replace(/^\*\*Present:\*\*.*$/m, lines.Pres);
  writeFileSync(stateFile, st);
  py('control/tools/scene_registry.py', '--write', '--canon', 'MAIN', '--root', '.');

  const files = {};
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== '__pycache__') walk(p); } else files[p.slice(root.length + 1)] = readFileSync(p, 'utf8'); } };
  walk(join(root, 'control')); walk(join(root, 'canons'));
  files['canons/MAIN/transcripts/live/captures/CAP-MN-20260101-000001.md'] = FILES['canons/MAIN/transcripts/live/captures/CAP-MN-20260101-000001.md'];
  const g = fakeGithub(files);
  const visible = [
    ['`MN-CP-20260101-001` — kitchen', `\`${ID}\` — lamp room`], ['`TX-MN-20260101-001` msg 0007', `\`${CAP}\` msg 0004`],
    ['**Location:** Lighthouse Kitchen.', '**Location:** Lamp Room.'], ['**Present:** Ada Vale and Bram.', '**Present:** Ada.'],
  ];
  // block edits are deliberately omitted: the server regenerates the Scene IDs block itself
  const state_edits = visible.map(([find, replace]) => ({ find, replace }));
  const prep = await call(g, 'prepare_checkpoint', args({ state_edits }));
  assert.equal(prep.status, 'PREPARED', JSON.stringify(prep));
  assert.equal((await call(g, 'save_checkpoint', { plan_token: prep.plan_token })).status, 'SAVED');

  // Python's view of the same visible edits.
  let expected = st;
  for (const [find, replace] of visible) expected = expected.replace(find, replace);
  writeFileSync(stateFile, expected);
  py('control/tools/scene_registry.py', '--write', '--canon', 'MAIN', '--root', '.');
  assert.equal(g.files['canons/MAIN/00_CURRENT_STATE.md'], readFileSync(stateFile, 'utf8'));
  assert.equal(g.files['canons/MAIN/registry/registry.json'], readFileSync(join(canon, 'registry/registry.json'), 'utf8'));
  py('control/tools/scene_registry.py', '--check', '--canon', 'MAIN', '--root', '.');
});

test('an explicit STORYWEAVE_PLAN_SECRET signs plans independently of the write token', async () => {
  const withSecret = { ...ENV, STORYWEAVE_PLAN_SECRET: 'long-random-secret' };
  const g = fresh();
  const { plan_token } = await call(g, 'prepare_checkpoint', args(), withSecret);
  assert.equal((await call(g, 'save_checkpoint', { plan_token }, { ...withSecret, GITHUB_WRITE_TOKEN: 'ghp_rotated' })).status, 'SAVED', 'rotating the write token does not invalidate the plan');
  const g2 = fresh();
  const t2 = (await call(g2, 'prepare_checkpoint', args(), withSecret)).plan_token;
  assert.equal((await call(g2, 'save_checkpoint', { plan_token: t2 }, { ...withSecret, STORYWEAVE_PLAN_SECRET: 'another' })).code, 'PLAN_INVALID');
  assert.equal((await call(g2, 'save_checkpoint', { plan_token: t2 })).code, 'PLAN_INVALID', 'without the secret the write-token key does not open it');
});

test('a transcript import landing during the save is committed over; a new capture is not', async () => {
  const g = fresh();
  const { plan_token } = await call(g, 'prepare_checkpoint', args());
  g.git.interveneOnRef.push({ 'canons/MAIN/transcripts/sessions/y/TX.md': 'imported\n', 'canons/MAIN/transcripts/live/manifest.yaml': 'next_sequence: 3\n' });
  const v = await call(g, 'save_checkpoint', { plan_token });
  assert.equal(v.status, 'SAVED');
  assert.equal(v.rebased_over_commits, 1);
  assert.equal(v.base_sha, 'a'.repeat(40));
  assert.deepEqual(g.git.refUpdates[0].parents, [v.parent_sha]);
  assert.equal(g.files['canons/MAIN/transcripts/sessions/y/TX.md'], 'imported\n');

  const g2 = fresh();
  const t2 = (await call(g2, 'prepare_checkpoint', args())).plan_token;
  g2.git.interveneOnRef.push({ 'canons/MAIN/transcripts/live/captures/CAP-MN-20260102-000002.md': 'x' });
  const c = await call(g2, 'save_checkpoint', { plan_token: t2 });
  assert.equal(c.code, 'CHECKPOINT_CONFLICT');
  assert.deepEqual(c.details.changed_paths, ['canons/MAIN/transcripts/live/captures/CAP-MN-20260102-000002.md']);
  assert.equal(g2.git.refUpdates.length, 0);
});
