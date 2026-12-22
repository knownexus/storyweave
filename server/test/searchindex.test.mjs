import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleRpc } from '../src/rpc.mjs';
import { tokenize, bucketOf, queryTerms } from '../src/searchindex.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';

const BUILDER = join(dirname(fileURLToPath(import.meta.url)), '../../control/tools/build_search_index.py');
const env = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_test' };
const INDEX_SHA = 'e'.repeat(40);

/** Run the real Python builder over `files` and return the index branch as {path: Buffer}. */
function buildIndex(files, sha = INDEX_SHA) {
  const root = mkdtempSync(join(tmpdir(), 'sw-idx-src-'));
  const out = mkdtempSync(join(tmpdir(), 'sw-idx-out-'));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  execFileSync('python3', [BUILDER, '--root', root, '--out', out], { stdio: 'pipe' });
  const index = {};
  const walk = (d) => { for (const n of readdirSync(d)) { const f = join(d, n); if (statSync(f).isDirectory()) walk(f); else index[relative(out, f)] = readFileSync(f); } };
  walk(out);
  return { sha, files: index };
}

const lookup = async (args, files, index) => {
  const gh = fakeGithub(files, { index });
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'continuity_lookup', arguments: args } }, { env, fetcher: gh.fetcher });
  return { v: r.result.structuredContent, gh };
};

const BASE = {
  ...FILES,
  'canons/MAIN/registry/characters.yaml': 'characters:\n  - id: CHR-cole\n    name: Cole\n    aliases: [the harbour master]\n',
  'canons/MAIN/10_World_Glossary.md': '# Glossary\n\n## Places\n\nThe harbour master keeps the tide tables in a tin box.\n',
  'canons/MAIN/reference/deep/Notes.md': '# Notes\n\nThe storm bell was cast from a melted anchor.\n',
  'canons/MAIN/transcripts/sessions/2026-01-01/TX-MN-20260101-001/shard-001.md': '# Session\n\n---\n\n**You**:\n\nDo you remember the green lantern?\n\n---\n\n**ChatGPT**:\n\nCole says the green lantern was his mother\'s, lost in the flood.\n',
};

test('tokenizer and bucket hash match the Python builder', () => {
  // Same fixture as test_build_search_index.py.
  const s = 'Umbra’s brass-wire LAMP, the Keeper\'s 3rd “Ünïcode” café; it\'s don\'t A1 ok';
  const words = tokenize(s);
  assert.deepEqual(words, ['umbra', 'brass', 'wire', 'lamp', 'keeper', '3rd', 'ünïcode', 'café', "don't"]);
  assert.deepEqual(words.map((w) => bucketOf(w)), [226, 234, 152, 59, 191, 28, 43, 73, 109]);
});

test('alias expansion adds the other names of a registered person at half weight', () => {
  const t = queryTerms('what did the harbour master lose', [['Cole', 'the harbour master']]);
  assert.equal(t.get('harbour'), 1);
  assert.equal(t.get('cole'), 0.5);
});

test('indexed lookup: deep files, transcripts kept apart, aliases, fresh status, exact lines', async () => {
  const index = buildIndex(BASE);
  const { v, gh } = await lookup({ query: 'storm bell anchor' }, BASE, index);
  assert.equal(v.status, 'OK');
  assert.equal(v.index.status, 'fresh');
  assert.equal(v.results[0].path, 'canons/MAIN/reference/deep/Notes.md');
  assert.equal(v.results[0].retrieval, 'index');
  assert.match(v.results[0].text, /melted anchor/);
  const lines = BASE['canons/MAIN/reference/deep/Notes.md'].split('\n');
  assert.equal(v.results[0].text, lines.slice(v.results[0].start_line - 1, v.results[0].end_line).join('\n'));
  assert.ok(gh.calls.every((c) => (c.init.method ?? 'GET') === 'GET'), 'read-only');

  const tx = (await lookup({ query: 'harbour master green lantern' }, BASE, index)).v;
  assert.ok(tx.transcript_evidence.some((r) => r.authority === 'transcript_evidence' && /green lantern/.test(r.text)), 'alias Cole found in the transcript');
  assert.ok(tx.results.every((r) => !r.path.includes('/transcripts/')));
  assert.match(tx.transcript_note, /not canon until synced/);

  const canonOnly = (await lookup({ query: 'green lantern', scope: 'canon' }, BASE, index)).v;
  assert.equal(canonOnly.transcript_evidence, undefined);
  assert.ok(canonOnly.results.every((r) => !r.path.includes('/transcripts/')));
});

test('scene index hits are found by topic and marked scene_index, indexed or live', async () => {
  const files = { ...BASE, 'canons/MAIN/transcripts/scenes/TX-MN-20260101-001.md': '# Scene index\n\n## 0001-0002 — Heirloom\n\n- **Package:** TX-MN-20260101-001\n- **Topics:** heirloom, bereavement\n\nCole explains the lantern.\n' };
  for (const index of [buildIndex(files), buildIndex(BASE)]) {
    const { v } = await lookup({ query: 'heirloom bereavement' }, files, index);
    assert.equal(v.transcript_evidence[0].authority, 'scene_index');
    assert.match(v.transcript_evidence[0].text, /0001-0002/);
    assert.equal(v.results.length, 0);
  }
});

test('files changed since the index are scanned live, never trusted from the stale index', async () => {
  const index = buildIndex(BASE);
  const changed = { ...BASE, 'canons/MAIN/reference/deep/Notes.md': '# Notes\n\nThe storm bell was recast in silver after the fire.\n', 'canons/MAIN/09_Open_Questions.md': '# Questions\n\nWho rang the storm bell at midnight?\n' };
  const { v } = await lookup({ query: 'storm bell silver' }, changed, index);
  assert.equal(v.index.status, 'partial');
  assert.equal(v.index.changed_since_index, 2);
  assert.equal(v.index.scanned_live, 2);
  const notes = v.results.find((r) => r.path.endsWith('Notes.md'));
  assert.equal(notes.retrieval, 'live');
  assert.match(notes.text, /silver/);
  assert.ok(!v.results.some((r) => /melted anchor/.test(r.text)), 'stale indexed text is never returned');
});

test('no index branch: live scan, says so, and transcripts are not searched', async () => {
  const { v } = await lookup({ query: 'storm bell anchor' }, BASE, undefined);
  assert.equal(v.index.status, 'absent');
  assert.match(v.index.message, /transcripts were not searched/);
  assert.equal(v.status, 'OK');
});

test('an index read that fails transiently falls back to the live scan', async () => {
  const index = buildIndex(BASE, 'f'.repeat(40)); // an index commit no earlier test has cached
  const gh = fakeGithub(BASE, { index });
  const flaky = async (url, init) => (url.includes('manifest.json.gz') ? new Response('{}', { status: 503 }) : gh.fetcher(url, init));
  const { setSleep } = await import('../src/github.mjs');
  const restore = setSleep(async () => {});
  try {
    const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'continuity_lookup', arguments: { query: 'storm bell anchor' } } }, { env, fetcher: flaky });
    assert.equal(r.result.structuredContent.index.status, 'unavailable');
    assert.equal(r.result.structuredContent.status, 'OK');
  } finally {
    setSleep(restore);
  }
});
