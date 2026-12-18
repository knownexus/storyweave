// Run against local Wrangler only, using an empty catalog and a disposable key.
import assert from 'node:assert/strict';

const base = 'http://localhost:8799';
const schema = await (await fetch(base + '/openapi.json')).json();
assert.equal(schema.servers[0].url, base);
assert.equal(Object.keys(schema.paths).length, 9);
assert.ok(!JSON.stringify(schema).includes('c'.repeat(64)));
const call = (name, key, args) => fetch(base + '/actions/' + name, {
  method: args ? 'POST' : 'GET',
  headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
  body: JSON.stringify(args),
});
const key = 'c'.repeat(64);
for (const invalid of [undefined, 'x'.repeat(64)]) {
  assert.equal((await call('list_stories', invalid)).status, 401);
}
assert.deepEqual(await (await call('list_stories', key)).json(), { stories: [] });
for (const name of ['save_checkpoint', 'save_chapter', 'advance_transcript', 'capture_visible_tail', 'update_plot_points']) {
  assert.equal((await call(name, key, { apply: true })).status, 404);
}
for (const [path, { post }] of Object.entries(schema.paths)) {
  if (!post) continue;
  assert.equal(path, '/actions/' + post.operationId);
  assert.ok(post.requestBody.content['application/json'].schema.required.includes('story_id'));
  assert.equal((await call(post.operationId, key, {})).status, 400);
}
const denied = await call('open_story', key, { story_id: 'other' });
assert.equal((await denied.json()).code, 'UNKNOWN_STORY');
console.log('Actions discovery, authentication, isolation and read-only checks passed.');
