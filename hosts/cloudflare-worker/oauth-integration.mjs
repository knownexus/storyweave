import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
await build({entryPoints:['src/worker.mjs'], bundle:true, format:'esm', platform:'neutral', mainFields:['main','module'], external:['cloudflare:workers'], outfile:'bundled.mjs'});
const base='https://mcp.example.test', resource=base+'/mcp', callback='https://chatgpt.com/connector_platform_oauth_redirect', key='f'.repeat(64), verifier='a'.repeat(64);
const mf = new Miniflare({ workers: [{
  modules: true, scriptPath: 'bundled.mjs', compatibilityDate: '2026-08-01',
  compatibilityFlags: ['global_fetch_strictly_public'], kvNamespaces: ['OAUTH_KV'],
  d1Databases: ['STORYWEAVE_DB'],
  bindings: {
    STORYWEAVE_MCP_RESOURCE: resource, STORYWEAVE_OWNER_KEY: key,
    STORYWEAVE_STORIES: '{}', STORYWEAVE_PROVISIONING: 'enabled', STORYWEAVE_OWNER: 'fixture',
    STORYWEAVE_ORIGIN: base, STORYWEAVE_ACTIONS_KEY: 'c'.repeat(64),
    STORYWEAVE_CREATE_TOKEN: 'create-fixture', GITHUB_TOKEN: 'read-fixture',
  },
  async outboundService(request) {
    const root = 'https://api.github.com/repos/';
    const repo = 'fixture/story-test';
    const info = { id: 123, private: true, full_name: repo };
    if (request.url === root + 'knownexus/storyweave/generate' && request.method === 'POST') {
      assert.equal(request.headers.get('Authorization'), 'Bearer create-fixture');
      assert.deepEqual(await request.json(), { owner: 'fixture', name: 'story-test', private: true, include_all_branches: false });
      return Response.json(info, { status: 201 });
    }
    assert.equal(request.headers.get('Authorization'), 'Bearer read-fixture');
    if (request.url === root + repo) return Response.json(info);
    if (request.url === root + repo + '/commits/main') return Response.json({ sha: 'a'.repeat(40) });
    if (request.url.startsWith(root + repo + '/git/trees/')) return Response.json({ tree: [], truncated: false });
    if (request.url.startsWith(root + repo + '/contents/')) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      const text = path.endsWith('/branch_registry.yaml') ? 'primary: MAIN\nbranches:\n  MAIN:\n    path: canons/MAIN\n    prefix: MN\n' : 'fixture';
      return Response.json({ type: 'file', sha: 'b'.repeat(40), encoding: 'base64', content: btoa(text) });
    }
    return new Response(null, { status: 404 });
  },
}] });
const req=(p, init)=>mf.dispatchFetch(base+p,init);
try {
  const as=await req('/.well-known/oauth-authorization-server'); assert.equal(as.status,200); const metadata=await as.json(); assert.equal(metadata.client_id_metadata_document_supported,true);
  assert.equal(metadata.issuer,base); assert.equal(metadata.registration_endpoint,base+'/oauth/register'); assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
  const pr=await req('/.well-known/oauth-protected-resource/mcp'); assert.equal(pr.status,200); assert.equal((await pr.json()).resource,resource);
  const rpc={jsonrpc:'2.0',id:1,method:'tools/list'};
  const unauth=await req('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(rpc)}); assert.equal(unauth.status,401); console.log('challenge',unauth.headers.get('www-authenticate'));
  const register=await req('/oauth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({redirect_uris:[callback],client_name:'Test ChatGPT',grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'})}); const client=await register.json();  assert.equal(register.status,201);
  const params=new URLSearchParams({response_type:'code',client_id:client.client_id,redirect_uri:callback,scope:'storyweave offline_access',state:'test-state',resource,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  const get=await req('/authorize?'+params); const page=await get.text();  assert.equal(get.status,200); assert.equal(get.headers.get('referrer-policy'),'strict-origin');
  const cookie=get.headers.get('set-cookie').split(';')[0], handle=page.match(/name="handle" value="([^"]+)"/)[1];
  for (const origin of ['null','https://other.example']) {
    const rejected=await req('/authorize',{method:'POST',redirect:'manual',headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({handle,key,decision:'approve'})});
    assert.equal(rejected.status,403);
  }
  const consent=await req('/authorize',{method:'POST',redirect:'manual',headers:{origin:base,cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({handle,key,decision:'approve'})});  assert.equal(consent.status,302); assert.equal(consent.headers.get('referrer-policy'),'no-referrer'); const redirect=new URL(consent.headers.get('location')); assert.equal(redirect.searchParams.get('state'),'test-state'); assert.equal(redirect.searchParams.get('iss'),base);
  // Exercise the legacy endpoint saved by existing ChatGPT connections.
  const token=await req('/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,code:redirect.searchParams.get('code'),code_verifier:verifier,redirect_uri:callback,resource})}); const tokens=await token.json();  assert.equal(token.status,200); assert.ok(tokens.refresh_token);
  const refresh=await req('/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',client_id:client.client_id,refresh_token:tokens.refresh_token,resource})});
  assert.equal(refresh.status,200);
  for (const endpoint of ['/token','/oauth/token']) {
    const invalid=await req(endpoint,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,code:'invalid',code_verifier:verifier,redirect_uri:callback,resource})});
    assert.equal(invalid.status,400);
    assert.equal((await invalid.json()).error,'invalid_grant');
  }
  const result=await req('/mcp',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tokens.access_token},body:JSON.stringify(rpc)}); console.log('MCP',result.status); assert.equal(result.status,200); const response=await result.json(); assert.ok(response.result.tools.length);
  const db = await mf.getD1Database('STORYWEAVE_DB');
  await db.prepare(readFileSync('stories.sql', 'utf8')).run();
  const call = async (name, args = {}) => {
    const reply = await req('/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokens.access_token },
      body: JSON.stringify({ ...rpc, method: 'tools/call', params: { name, arguments: args } }),
    });
    return (await reply.json()).result.structuredContent;
  };
  assert.deepEqual(await call('list_stories'), { stories: [] });
  const preview = await call('create_story', { story_id: 'test' });
  assert.equal(preview.status, 'PREVIEW');
  const created = await call('create_story', { story_id: 'test', apply: true, confirm_repo: preview.repo });
  assert.equal(created.status, 'REGISTERED', JSON.stringify(created));
  assert.deepEqual(await call('list_stories'), { stories: ['test'] });
  assert.equal((await call('open_story', { story_id: 'test' })).status, 'OK');
  const schema = await (await req('/openapi.json')).json();
  assert.equal(Object.keys(schema.paths).length, 10); // includes read_transcript
  const headers = { authorization: 'Bearer ' + 'c'.repeat(64) };
  assert.equal((await req('/actions/create_story', { method: 'POST', headers })).status, 404);
  assert.deepEqual(await (await req('/actions/list_stories', { headers })).json(), { stories: ['test'] });
  console.log('PASS: private generation with simulated GitHub, D1 registry, reopen and Actions isolation');
  console.log('PASS: real provider discovery, DCR, PKCE, owner consent and protected MCP');
} finally { await mf.dispose(); }
