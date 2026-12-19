import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
await build({entryPoints:['src/worker.mjs'], bundle:true, format:'esm', platform:'neutral', mainFields:['main','module'], external:['cloudflare:workers'], outfile:'bundled.mjs'});
const base='https://mcp.example.test', resource=base+'/mcp', callback='https://chatgpt.com/connector_platform_oauth_redirect', key='f'.repeat(64), verifier='a'.repeat(64);
const mf = new Miniflare({workers:[{modules:true,scriptPath:'bundled.mjs',compatibilityDate:'2026-08-01',compatibilityFlags:['global_fetch_strictly_public'],kvNamespaces:['OAUTH_KV'],bindings:{STORYWEAVE_MCP_RESOURCE:resource,STORYWEAVE_OWNER_KEY:key}}]});
const req=(p, init)=>mf.dispatchFetch(base+p,init);
try {
  const as=await req('/.well-known/oauth-authorization-server'); assert.equal(as.status,200); const metadata=await as.json(); assert.equal(metadata.client_id_metadata_document_supported,true);
  assert.equal(metadata.issuer,base); assert.equal(metadata.registration_endpoint,base+'/oauth/register'); assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
  const pr=await req('/.well-known/oauth-protected-resource/mcp'); assert.equal(pr.status,200); assert.equal((await pr.json()).resource,resource);
  const rpc={jsonrpc:'2.0',id:1,method:'tools/list'};
  const unauth=await req('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(rpc)}); assert.equal(unauth.status,401); console.log('challenge',unauth.headers.get('www-authenticate'));
  const register=await req('/oauth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({redirect_uris:[callback],client_name:'Test ChatGPT',grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'})}); const client=await register.json();  assert.equal(register.status,201);
  const params=new URLSearchParams({response_type:'code',client_id:client.client_id,redirect_uri:callback,scope:'storyweave',state:'test-state',resource,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  const get=await req('/authorize?'+params); const page=await get.text();  assert.equal(get.status,200);
  const cookie=get.headers.get('set-cookie').split(';')[0], handle=page.match(/name="handle" value="([^"]+)"/)[1];
  const consent=await req('/authorize',{method:'POST',redirect:'manual',headers:{origin:base,cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({handle,key,decision:'approve'})});  assert.equal(consent.status,302); const redirect=new URL(consent.headers.get('location')); assert.equal(redirect.searchParams.get('state'),'test-state'); assert.equal(redirect.searchParams.get('iss'),base);
  const token=await req('/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,code:redirect.searchParams.get('code'),code_verifier:verifier,redirect_uri:callback,resource})}); const tokens=await token.json();  assert.equal(token.status,200);
  const result=await req('/mcp',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tokens.access_token},body:JSON.stringify(rpc)}); console.log('MCP',result.status); assert.equal(result.status,200); const response=await result.json(); assert.ok(response.result.tools.length);
  console.log('PASS: real provider discovery, DCR, PKCE, owner consent and protected MCP');
} finally { await mf.dispose(); }
