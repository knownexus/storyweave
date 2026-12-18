// Only targets a local Wrangler test instance with fixture credentials.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

const base = 'http://localhost:8799';
const redirect_uri = 'https://chatgpt.com/connector/oauth/test';
const resource = base + '/mcp';
const request = (path, init) => fetch(base + path, { redirect: 'manual', ...init });
const post = (path, data) => request(path, { method: 'POST', headers: { Origin: base }, body: new URLSearchParams(data) });
for (const path of ['/mcp', '/mcp/status']) assert.equal((await request(path)).status, 401);
const registration = await request('/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_name: 'Local test', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' }),
});
assert.equal(registration.status, 201);
const { client_id } = await registration.json();
const code_verifier = randomBytes(32).toString('base64url');
const code_challenge = createHash('sha256').update(code_verifier).digest('base64url');
const path = '/authorize?' + new URLSearchParams({
  response_type: 'code', client_id, redirect_uri, resource, state: 'test', scope: 'storyweave',
  code_challenge, code_challenge_method: 'S256',
});
assert.equal((await request(path)).status, 200);
assert.equal((await post(path, { key: 'b'.repeat(64) })).status, 403);
const response = await post(path, { key: 'a'.repeat(64) });
assert.equal(response.status, 303);
const code = new URL(response.headers.get('location')).searchParams.get('code');
const token = await post('/token', { grant_type: 'authorization_code', code, code_verifier, client_id, redirect_uri, resource });
assert.equal(token.status, 200);
const { access_token } = await token.json();
const call = async (method, params) => {
  const response = await request('/mcp', {
    method: 'POST', headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).result;
};
assert.equal((await call('tools/list')).tools.length, 15);
const expected = process.argv.includes('--empty') ? [] : ['alpha', 'beta'];
assert.deepEqual((await call('tools/call', { name: 'list_stories' })).structuredContent.stories, expected);
console.log('OAuth and authenticated MCP discovery passed.');
