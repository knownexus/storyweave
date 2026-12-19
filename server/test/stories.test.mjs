import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRpc } from '../src/rpc.mjs';
import { fakeGithub, FILES, SHA_B } from './fake-github.mjs';

const env = {
  STORYWEAVE_STORIES: JSON.stringify({ alpha: 'o/a', beta: 'o/b', template: 'Knownexus/Storyweave' }),
  STORYWEAVE_REPO: 'o/fallback', GITHUB_TOKEN: 'test', STORYWEAVE_CHECKPOINT_WRITES: 'enabled',
};
async function call(name, args, fetcher, config = env) {
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  return (await handleRpc(rpc, { env: config, fetcher })).result.structuredContent;
}

test('catalog rejects missing, invented and injected destinations without reading GitHub', async () => {
  const gh = fakeGithub(FILES);
  assert.deepEqual(await call('list_stories', {}, gh.fetcher, { STORYWEAVE_STORIES: '{}' }), { stories: [] });
  assert.deepEqual((await call('list_stories', {}, gh.fetcher)).stories, ['alpha', 'beta', 'template']);
  for (const args of [{}, { story_id: 'constructor' }, { story_id: 'unknown' }, { story_id: 'alpha', repo: 'o/b' }]) {
    assert.equal((await call('get_scene_context', args, gh.fetcher)).status, 'ERROR');
  }
  for (const value of ['', '[]', '{"alpha":"../bad"}', '{"a":"o/a","b":"O/A"}']) {
    const config = { ...env, STORYWEAVE_STORIES: value };
    assert.equal((await call('open_story', { story_id: 'alpha' }, gh.fetcher, config)).code, 'CONFIG_STORIES');
  }
  assert.equal(gh.calls.length, 0);
});

test('concurrent switches never change another request’s story', async () => {
  const a = fakeGithub(FILES, { repo: 'o/a' });
  const b = fakeGithub(FILES, { repo: 'o/b', head: SHA_B });
  const [first, second] = await Promise.all([
    call('open_story', { story_id: 'alpha' }, a.fetcher),
    call('switch_story', { story_id: 'beta' }, b.fetcher),
  ]);
  assert.equal(first.story_id, 'alpha');
  assert.equal(second.grounding_sha, SHA_B);
  const summary = await call('get_story_status', { story_id: 'alpha' }, a.fetcher);
  assert.equal(summary.grounding_sha, first.grounding_sha);
  assert.ok(summary.scene.location);
  assert.ok(!('current_state' in summary));
});

test('capture requires matching confirmation, blocks template and writes only to chosen story', async () => {
  const gh = fakeGithub({ ...FILES }, { repo: 'o/a' });
  const visible_tail = ['hello there', 'Hi, welcome in.', 'second', 'reply two', 'third', 'reply three']
    .map((text, i) => ({ role: i % 2 ? 'assistant' : 'user', text }));
  const save = (story_id, confirm_story) => call('capture_visible_tail',
    { story_id, confirm_story, visible_tail, apply: true }, gh.fetcher);
  assert.equal((await save('alpha', 'beta')).code, 'CONFIRM_STORY');
  assert.equal((await save('template', 'template')).code, 'WRITES_DISABLED');
  assert.equal(gh.calls.length, 0);
  assert.equal((await save('alpha', 'alpha')).status, 'CAPTURED');
  assert.equal(gh.puts.written.length, 1);
});

test('sync saves require destination confirmation too', async () => {
  const gh = fakeGithub(FILES, { repo: 'o/a' });
  const result = await call('save_sync', { story_id: 'alpha', plan_token: 'x'.repeat(40) }, gh.fetcher);
  assert.equal(result.code, 'CONFIRM_STORY');
  assert.equal(gh.calls.length, 0);
});
