import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { handleActions } from './actions.mjs';
import { handleMcp, handleStatus } from './http.mjs';
import { callback, configured, ownerAuth, SCOPE } from './owner-auth.mjs';

// Never infer the canonical public issuer from an untrusted Host or forwarded header.
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/openapi.json' || pathname.startsWith('/actions/')) return handleActions(request, env);
    let resource;
    try { resource = new URL(env.STORYWEAVE_MCP_RESOURCE || env.STORYWEAVE_ORIGIN + '/mcp'); } catch {
      return new Response('OAuth resource is not configured', { status: 503 });
    }
    if (resource.protocol !== 'https:' || resource.pathname !== '/mcp' || resource.search || resource.hash ||
        resource.username || resource.password || resource.origin !== new URL(request.url).origin ||
        !configured(env) || !env.OAUTH_KV) {
      return new Response('OAuth configuration unavailable', { status: 503 });
    }
    const provider = new OAuthProvider({
      apiRoute: '/mcp',
      apiHandler: { fetch: (req, bindings, context) => {
        if (context.props?.userId !== 'owner') return new Response('Access denied', { status: 403 });
        if (pathname === '/mcp/status') return handleStatus(req, bindings);
        if (pathname !== '/mcp') return new Response('Not found', { status: 404 });
        // A grant issued before provisioning was enabled cannot acquire new tools silently.
        const authorized = context.props.provisioning === true ? bindings : { ...bindings, STORYWEAVE_PROVISIONING: 'disabled' };
        return handleMcp(req, authorized);
      }},
      defaultHandler: { fetch: ownerAuth },
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/oauth/token',
      clientRegistrationEndpoint: '/oauth/register',
      resourceMetadata: { resource: resource.href, authorization_servers: [resource.origin], resource_name: 'Storyweave' },
      scopesSupported: [SCOPE],
      requiredScopes: [SCOPE],
      clientIdMetadataDocumentEnabled: true,
      clientRegistrationCallback: ({ clientMetadata }) => {
        if (!Array.isArray(clientMetadata.redirect_uris) || !clientMetadata.redirect_uris.length ||
            clientMetadata.redirect_uris.some(uri => uri !== callback(env))) {
          return { code: 'invalid_redirect_uri', description: 'Register the configured ChatGPT callback only.' };
        }
      },
    });
    // Older ChatGPT connector configurations may still have /token saved.
    // Route internally (no redirect or second token implementation), preserving
    // the method, form body, credentials and every provider security check.
    if (pathname === '/token') {
      const url = new URL(request.url);
      url.pathname = '/oauth/token';
      request = new Request(url, request);
    }
    return provider.fetch(request, env, ctx);
  }
};
