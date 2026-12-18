import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { loadMode, requireGuided, MODES } from '../src/mode.mjs';
import { Snapshot } from '../src/snapshot.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';

const cfg = { repo: 'o/n', branch: 'main', token: 't' };
const load = async (yaml) => {
  const files = { ...FILES };
  if (yaml !== undefined) files['story.yaml'] = yaml;
  return loadMode(await Snapshot.open(cfg, fakeGithub(files).fetcher));
};
const DEFAULTS = { pov: [], tense: 'past', person: 'third', passage_words: [150, 400], chapter_dir: 'chapters' };

test('MODES lists both modes', () => assert.deepEqual(MODES, ['roleplay', 'guided']));

test('no story.yaml is roleplay', async () => {
  assert.deepEqual(await load(undefined), { mode: 'roleplay', guided: null, warnings: [] });
});

test('story.yaml without mode key is roleplay', async () => {
  const r = await load('story:\n  title: x\n');
  assert.equal(r.mode, 'roleplay');
  assert.equal(r.guided, null);
});

test('mode guided with no block gets defaults', async () => {
  assert.deepEqual(await load('mode: guided\n'), { mode: 'guided', guided: DEFAULTS, warnings: [] });
});

test('full guided block overrides each default', async () => {
  const r = await load('mode: guided\nguided:\n  pov: [Ada, Bram]\n  tense: present\n  person: first\n  passage_words: [100, 250]\n  chapter_dir: book/chapters\n');
  assert.deepEqual(r.guided, { pov: ['Ada', 'Bram'], tense: 'present', person: 'first', passage_words: [100, 250], chapter_dir: 'book/chapters' });
});

test('guided block ignored in roleplay mode', async () => {
  const r = await load('mode: roleplay\nguided:\n  tense: present\n');
  assert.equal(r.guided, null);
});

test('invalid values are CONFIG_INVALID', async () => {
  await assert.rejects(load('mode: banana\n'), { code: 'CONFIG_INVALID' });
  await assert.rejects(load('mode: guided\nguided:\n  passage_words: [400, 150]\n'), { code: 'CONFIG_INVALID' });
  await assert.rejects(load('mode: guided\nguided:\n  chapter_dir: ../x\n'), { code: 'CONFIG_INVALID' });
  await assert.rejects(load('mode: guided\nguided:\n  tense: future\n'), { code: 'CONFIG_INVALID' });
  await assert.rejects(load('mode: guided\nguided:\n  person: second\n'), { code: 'CONFIG_INVALID' });
});

test('garbage YAML falls back to roleplay with one warning', async () => {
  const r = await load('a: [');
  assert.equal(r.mode, 'roleplay');
  assert.equal(r.guided, null);
  assert.equal(r.warnings.length, 1);
});

test('requireGuided throws WRONG_MODE in roleplay', () => {
  assert.throws(() => requireGuided({ mode: 'roleplay' }, 'save_chapter'), { code: 'WRONG_MODE' });
  assert.doesNotThrow(() => requireGuided({ mode: 'guided' }, 'save_chapter'));
});

const scene = async (yaml) => {
  const files = { ...FILES };
  if (yaml) files['story.yaml'] = yaml;
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_scene_context', arguments: {} } }, { env: { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_test' }, fetcher: fakeGithub(files).fetcher });
  return r.result.structuredContent;
};

test('get_scene_context reports mode', async () => {
  const a = await scene();
  assert.equal(a.mode, 'roleplay');
  assert.equal(a.guided, null);
  assert.ok(!('warnings' in a));
  const b = await scene('mode: guided\n');
  assert.equal(b.mode, 'guided');
  assert.deepEqual(b.guided, DEFAULTS);
});
