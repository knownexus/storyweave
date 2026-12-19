import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { handleRpc } from '../src/rpc.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';

const repo = 'owner/story-forest';
const apply = { story_id: 'forest', apply: true, confirm_repo: repo };
function fixture(t, postStatus = 201) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('../../hosts/cloudflare-worker/stories.sql', import.meta.url), 'utf8'));
  const registry = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        all: () => ({ results: stmt.all() }),
        bind: (...values) => ({ first: () => stmt.get(...values), run: () => stmt.run(...values) }),
      };
    },
  };
  const env = { STORYWEAVE_DB: registry, STORYWEAVE_PROVISIONING: 'enabled', STORYWEAVE_OWNER: 'owner',
    STORYWEAVE_STORIES: '{}', STORYWEAVE_CREATE_TOKEN: 'fixture-create', GITHUB_TOKEN: 'fixture-read' };
  const info = { private: true, id: 13, full_name: repo, template_repository: { full_name: 'knownexus/storyweave' } };
  const gh = fakeGithub(FILES, { repo });
  const posts = [];
  let ready = true;
  const fetcher = async (url, init) => {
    assert.equal(init.redirect, 'manual');
    if (init.method === 'POST') {
      assert.equal(url, 'https://api.github.com/repos/knownexus/storyweave/generate');
      assert.equal(init.headers.Authorization, 'Bearer fixture-create');
      posts.push(JSON.parse(init.body));
      return Response.json(info, { status: postStatus });
    }
    assert.equal(init.headers.Authorization, 'Bearer fixture-read');
    if (!ready) return Response.json({}, { status: 404 });
    if (url === 'https://api.github.com/repos/' + repo) return Response.json(info);
    return gh.fetcher(url, init);
  };
  async function call(name, args = {}) {
    const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
    const reply = await handleRpc(rpc, { env: { ...env }, fetcher });
    return reply.error ?? reply.result.structuredContent;
  }
  return { call, env, posts, info, ready: value => { ready = value; } };
}

test('provisioning is independent of checkpoint writes and requires explicit confirmation', async t => {
  const { call, env, posts } = fixture(t);
  assert.equal((await call('create_story', { story_id: 'forest' })).status, 'PREVIEW');
  assert.equal((await call('create_story', { ...apply, confirm_repo: 'owner/story-other' })).code, 'CONFIRM_REPO');
  for (const invalid of [{ private: false }, { owner: 'other' }, { story_id: '../bad' }]) {
    assert.equal((await call('create_story', { ...apply, ...invalid })).code, 'ARGUMENT_INVALID');
  }
  env.STORYWEAVE_STORIES = JSON.stringify({ reserved: repo });
  assert.equal((await call('create_story', apply)).code, 'STORY_CONFLICT');
  env.STORYWEAVE_PROVISIONING = 'disabled';
  assert.equal((await call('create_story', apply)).code, -32602);
  assert.equal(posts.length, 0);
});

test('create private, persist, reopen, and reject a replacement repository', async t => {
  const { call, env, posts, info } = fixture(t);
  assert.equal((await call('create_story', apply)).status, 'REGISTERED');
  assert.equal((await call('create_story', apply)).status, 'ALREADY_REGISTERED');
  assert.deepEqual(posts, [{ owner: 'owner', name: 'story-forest', private: true, include_all_branches: false }]);
  env.STORYWEAVE_PROVISIONING = 'disabled';
  assert.deepEqual(await call('list_stories'), { stories: ['forest'] });
  assert.equal((await call('open_story', { story_id: 'forest' })).status, 'OK');
  info.id++;
  assert.equal((await call('open_story', { story_id: 'forest' })).code, 'REPO_MISMATCH');
});

test('pending generation survives a retry without another POST', async t => {
  const { call, posts, ready, info } = fixture(t);
  ready(false);
  assert.equal((await call('create_story', apply)).status, 'CREATED_REGISTRATION_UNVERIFIED');
  assert.deepEqual(await call('list_stories'), { stories: [], pending: ['forest'] });
  assert.equal((await call('create_story', apply)).status, 'PENDING');
  ready(true);
  delete info.template_repository;
  assert.equal((await call('register_story', apply)).status, 'REGISTERED');
  assert.deepEqual(await call('list_stories'), { stories: ['forest'] });
  assert.equal(posts.length, 1);
});

test('manual registration requires the private template copy and never generates', async t => {
  const { call, posts, info } = fixture(t);
  info.private = false;
  assert.equal((await call('register_story', apply)).code, 'REPO_MISMATCH');
  info.private = true;
  info.template_repository.full_name = 'owner/unrelated';
  assert.equal((await call('register_story', apply)).code, 'TEMPLATE_MISMATCH');
  info.template_repository.full_name = 'knownexus/storyweave';
  assert.equal((await call('register_story', apply)).status, 'REGISTERED');
  assert.equal(posts.length, 0);
});

test('an ambiguous generation failure never automatically retries the POST', async t => {
  const { call, posts } = fixture(t, 503);
  const result = await call('create_story', apply);
  assert.equal(result.code, 'CREATE_UNVERIFIED');
  assert.equal(result.retryable, false);
  assert.equal(posts.length, 1);
  assert.deepEqual(await call('list_stories'), { stories: [] });
});
