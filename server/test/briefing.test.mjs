import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { LIMITS } from '../src/briefing.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';

const B = 'canons/MAIN';
const CAPS = `${B}/transcripts/live/captures`;
const capture = (seq, count, size = 0) => {
  const id = `CAP-MN-20260101-${seq}`;
  const body = Array.from({ length: count }, (_, i) => `### ${i % 2 ? 'ASSISTANT' : 'USER'}\n\nline ${seq}-${i + 1} ${'x'.repeat(size)}\n`).join('\n');
  return [`${CAPS}/${id}.md`, `# Live capture ${id}\n\nschema: storyweave-live-capture/v1\ncanon: MAIN\ncapture_id: ${id}\ncaptured_at: 2026-01-01T00:00:00Z\n\n## Messages\n\n${body}`];
};

const person = (id, name, aliases = []) => `  - id: ${id}\n    name: "${name}"\n    aliases: [${aliases.join(', ')}]\n    sheet: null\n`;
const files = (extra = {}) => ({
  ...FILES,
  [`${B}/00_CURRENT_STATE.md`]: FILES[`${B}/00_CURRENT_STATE.md`].replace(/\*\*Saved endpoint:\*\* `[^`]+` msg \d+/, '**Saved endpoint:** `CAP-MN-20260101-000001` msg 0030'),
  [`${B}/registry/registry.json`]: JSON.stringify({ scene: { present: ['CHR-ada', 'CHR-padawan-mira'] } }),
  [`${B}/registry/characters.yaml`]: `characters:\n${person('CHR-ada', 'Ada Vale', ['Ada'])}${person('CHR-mira-vale', 'Mira Vale', ['Mira'])}${person('CHR-padawan-mira', 'Padawan Mira')}`,
  [`${B}/01_Character_Bible.md`]: '# Bible\n\n## CHR-ada — Ada Vale\nMends lamps.\n\n## CHR-mira-vale — Mira Vale\nA mother.\n\n## CHR-padawan-mira — Padawan Mira\nA sister.\n\n## Developments Day 4\n- **Ada:** learned to weld.\n- **Mira:** phoned home.\n- **Padawan Mira:** met Ada.\n',
  [`${B}/03_Relationship_Map.md`]: '# Map\n\n| A | B |\n|---|---|\n| Ada Vale | Padawan Mira |\n| Ada Vale | Mira Vale |\n',
  [`${B}/05_Open_Threads_and_Unfinished_Business.md`]: '# Threads\n\n## Day 1 updates\n- **Lamp (OPEN):** still broken.\n\n## Day 4 updates\n- **Visit (OPEN):** tomorrow.\n- **Repair (DONE):** finished.\n',
  [`${B}/17_Agenda_and_Permissions.md`]: '# Agenda\n\n## Coming up\n\n| When | What |\n|---|---|\n| Day 5 | Council |\n\n## To do\n\nnothing\n',
  ...Object.fromEntries([capture('000001', 30)]),
  ...extra,
});

const ground = async (f) => {
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_scene_context', arguments: {} } }, { env: { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_test' }, fetcher: fakeGithub(f).fetcher });
  assert.equal(r.result.isError, false);
  return r.result.structuredContent;
};

test('grounding returns the last saved messages up to the saved endpoint', async () => {
  const v = await ground(files());
  assert.equal(v.recent_transcript.id, 'CAP-MN-20260101-000001');
  assert.equal(v.recent_transcript.to, 30);
  assert.equal(v.recent_transcript.messages.length, LIMITS.messages);
  assert.match(v.recent_transcript.messages.at(-1).text, /line 000001-30/);
});

test('a capture newer than the saved endpoint is the recent transcript, within the size limits', async () => {
  const v = await ground(files(Object.fromEntries([capture('000002', 20, 9000)])));
  assert.equal(v.recent_transcript.id, 'CAP-MN-20260101-000002');
  assert.equal(v.recent_transcript.to, 20);
  const lengths = v.recent_transcript.messages.map((m) => m.text.length);
  assert.ok(lengths.every((n) => n <= LIMITS.message + 1));
  assert.ok(lengths.reduce((a, b) => a + b) <= LIMITS.transcript + lengths.length);
});

test('grounding returns the present cast, without a namesake who is elsewhere', async () => {
  const { cast } = await ground(files());
  const [ada, mira] = cast.characters;
  assert.equal(ada.profile, 'Mends lamps.');
  assert.equal(ada.developments, '- **Ada:** learned to weld.');
  assert.equal(mira.developments, '- **Padawan Mira:** met Ada.');
  assert.equal(cast.relationships, '| Ada Vale | Padawan Mira |');
});

test('grounding returns open threads, what is coming up and the text of pending entries', async () => {
  const v = await ground(files());
  assert.match(v.open_threads.text, /Visit \(OPEN\)[\s\S]*Lamp \(OPEN\)/);
  assert.doesNotMatch(v.open_threads.text, /Repair/);
  assert.match(v.coming_up.text, /Day 5 \| Council/);
  assert.doesNotMatch(v.coming_up.text, /nothing/);
  assert.match(v.pending_ledger_entries[0].text, /^## MN-CP-20260101-001/);
});

test('a part that cannot be read is named and grounding still succeeds', async () => {
  const v = await ground(files({ [`${B}/registry/characters.yaml`]: 'characters:\n  nonsense\n', [`${B}/05_Open_Threads_and_Unfinished_Business.md`]: '  ' }));
  assert.equal(v.status, 'OK');
  assert.equal(v.open_threads, null);
  assert.ok(v.briefing_warnings.some((w) => w.startsWith('open_threads')));
});
