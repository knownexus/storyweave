import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedRequest, validOwnerKey, ownerAuth, DEFAULT_CALLBACK } from './owner-auth.mjs';
const key = 'a'.repeat(64);
const auth = {redirectUri: DEFAULT_CALLBACK, responseType:'code', codeChallengeMethod:'S256', codeChallenge:'A'.repeat(43)};
test('owner key is required and checked', async () => {
  assert.equal(await validOwnerKey(key,key),true);
  assert.equal(await validOwnerKey('b'.repeat(64),key),false);
  assert.equal(await validOwnerKey(key,undefined),false);
});
test('callback and S256 required', () => {
  assert.equal(allowedRequest(auth,{}),true);
  for (const change of [{redirectUri:'https://evil.example/callback'}, {codeChallengeMethod:'plain'}, {responseType:'token'}, {codeChallenge:''}])
    assert.equal(allowedRequest({...auth,...change},{}),false);
});
test('default handler is fail-closed, including unauthenticated POST', async () => {
  const url = 'https://mcp.example/authorize';
  assert.equal((await ownerAuth(new Request(url),{})).status,503);
  assert.equal((await ownerAuth(new Request('https://mcp.example/status'),{STORYWEAVE_OWNER_KEY:key})).status,404);
  for (const origin of ['https://evil.example', 'null', undefined]) {
    const headers = origin === undefined ? {} : { origin };
    const req = new Request(url, { method:'POST', headers, body:new URLSearchParams({key,decision:'approve'}) });
    assert.equal((await ownerAuth(req,{STORYWEAVE_OWNER_KEY:key})).status,403);
  }
});
test('only correct key can complete browser-bound consent', async () => {
  let completed = false;
  const env = {STORYWEAVE_OWNER_KEY:key,OAUTH_PROVIDER:{
    approveConsent: async () => ({request:auth,headers:new Headers()}),
    completeAuthorization: async options => { completed = true; assert.equal(options.props.userId,'owner'); return {redirectTo:DEFAULT_CALLBACK}; }
  }};
  const req = value => new Request('https://mcp.example/authorize',{method:'POST',headers:{origin:'https://mcp.example'},body:new URLSearchParams({key:value,decision:'approve',handle:'test'})});
  assert.equal((await ownerAuth(req('b'.repeat(64)),env)).status,403);
  assert.equal(completed,false);
  const approved = await ownerAuth(req(key),env);
  assert.equal(approved.status,302);
  assert.equal(approved.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(completed,true);
});

test('consent page preserves same-origin form POST Origin without exposing OAuth query', async () => {
  const env = { STORYWEAVE_OWNER_KEY:key, OAUTH_PROVIDER:{
    parseAuthRequest:async () => auth,
    describeConsent:async () => ({clientName:'Fixture',redirectHost:'chatgpt.com'}),
    beginConsent:async () => ({handle:'fixture',headers:new Headers({'Content-Security-Policy':"frame-ancestors 'none'"})})
  }};
  const page = await ownerAuth(new Request('https://mcp.example/authorize?state=fixture'),env);
  assert.equal(page.status,200);
  assert.equal(page.headers.get('Referrer-Policy'),'strict-origin');
  assert.match(await page.text(), /<form method="post" action="\/authorize">/);
});
