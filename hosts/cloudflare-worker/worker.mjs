import { handleActions } from './src/actions.mjs';
import OAuthProvider from '@cloudflare/workers-oauth-provider';
import { handleMcp, handleStatus } from './src/http.mjs';

const deny = () => new Response('Access denied', { status: 403 });
const ownerLogin = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/authorize') return new Response('Not found', { status: 404 });
    let auth;
    try {
      auth = await env.OAUTH_PROVIDER.parseAuthRequest(request);
    } catch {
      return deny();
    }
    if (auth.redirectUri !== env.STORYWEAVE_CALLBACK || auth.codeChallengeMethod !== 'S256' ||
        !auth.codeChallenge || auth.scope.some(s => !['storyweave', 'offline_access'].includes(s))) return deny();
    if (request.method === 'GET') {
      return new Response(`<!doctype html><meta charset="utf-8"><title>Connect Storyweave</title>
        <h1>Connect ChatGPT to Storyweave?</h1>
        <p>This grants access to all configured stories, including any enabled writes.
        Only approve a connection you started in ChatGPT. Close this tab to cancel.</p>
        <form method="post"><label>Storyweave owner key
        <input name="key" type="password" required autocomplete="off"></label>
        <button>Allow access</button></form>`, { headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy': 'strict-origin',
      } });
    }
    if (request.method !== 'POST' || request.headers.get('origin') !== url.origin ||
        !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return deny();
    const key = (await request.formData()).get('key');
    const bytes = new TextEncoder();
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) ||
        !crypto.subtle.timingSafeEqual(bytes.encode(key), bytes.encode(env.STORYWEAVE_OWNER_KEY))) return deny();
    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request: auth, userId: 'owner', scope: auth.scope, metadata: {}, props: { owner: true },
    });
    return Response.redirect(redirectTo, 303);
  },
};

const api = {
  fetch(request, env, ctx) {
    if (!ctx.props?.owner) return deny();
    switch (new URL(request.url).pathname) {
      case '/mcp': return handleMcp(request, env);
      case '/mcp/status': return handleStatus(request, env);
      default: return new Response('Not found', { status: 404 });
    }
  },
};

export default {
  fetch(request, env, ctx) {
    const { origin, pathname } = new URL(request.url);
    if (pathname === '/openapi.json' || pathname.startsWith('/actions/')) return handleActions(request, env);
    if (origin !== env.STORYWEAVE_ORIGIN || !/^[a-f0-9]{64}$/.test(env.STORYWEAVE_OWNER_KEY ?? '') ||
        !env.STORYWEAVE_CALLBACK?.startsWith('https://chatgpt.com/')) return deny();
    const provider = new OAuthProvider({
      apiRoute: '/mcp', apiHandler: api, defaultHandler: ownerLogin,
      authorizeEndpoint: '/authorize', tokenEndpoint: '/token', clientRegistrationEndpoint: '/register',
      scopesSupported: ['storyweave', 'offline_access'], clientIdMetadataDocumentEnabled: false,
      resourceMetadata: { resource: origin + '/mcp', authorization_servers: [origin] },
      accessTokenTTL: 3600, refreshTokenTTL: 2592000,
    });
    return provider.fetch(request, env, ctx);
  },
};
