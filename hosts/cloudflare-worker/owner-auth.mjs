// The OAuth library owns client registration, PKCE, token issuance/validation,
 // browser-bound consent handles and redirects. This module authenticates the sole owner.
export const SCOPE = 'storyweave';
export const DEFAULT_CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect';
export const callback = env => env.STORYWEAVE_OAUTH_CALLBACK || env.STORYWEAVE_CALLBACK || DEFAULT_CALLBACK;
export const configured = env => /^[a-f0-9]{64}$/i.test(env.STORYWEAVE_OWNER_KEY || '');
const escape = value => String(value).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const error = (message, status) => new Response(message, { status, headers: {
  'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer'
}});
export async function validOwnerKey(input, expected) {
  if (typeof input !== 'string' || !/^[a-f0-9]{64}$/i.test(input) || !/^[a-f0-9]{64}$/i.test(expected || '')) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([input, expected].map(x => crypto.subtle.digest('SHA-256', encoder.encode(x))));
  const aa = new Uint8Array(a), bb = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < aa.length; i++) difference |= aa[i] ^ bb[i];
  return difference === 0;
}
export function allowedRequest(auth, env) {
  return auth.redirectUri === callback(env) && auth.responseType === 'code' && auth.codeChallengeMethod === 'S256' &&
    typeof auth.codeChallenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(auth.codeChallenge);
}
export async function ownerAuth(request, env) {
  if (new URL(request.url).pathname !== '/authorize') return error('Not found', 404);
  if (!configured(env)) return error('Owner authentication is not configured.', 503);
  const oauth = env.OAUTH_PROVIDER;
  if (request.method === 'GET') {
    try {
      const auth = await oauth.parseAuthRequest(request);
      if (!allowedRequest(auth, env)) return error('Unsupported callback or PKCE request.', 400);
      const details = await oauth.describeConsent(auth);
      const consent = await oauth.beginConsent(auth);
      consent.headers.set('Content-Type', 'text/html; charset=utf-8');
      consent.headers.set('Cache-Control', 'no-store');
      // Native same-origin form submissions use an opaque (null) Origin under
      // no-referrer. Send only the origin, never the authorization query string,
      // so strict same-origin POST validation still works in browsers.
      consent.headers.set('Referrer-Policy', 'strict-origin');
      return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Storyweave authorization</title>
<h1>Authorize Storyweave</h1><p>Client: ${escape(details.clientName)} (name may be self-asserted)</p>
<p>Callback: ${escape(details.redirectHost)}. This grants access to all registered stories, including writes if enabled on the Worker. ${env.STORYWEAVE_PROVISIONING === 'enabled' ? 'This client can also create and register private GitHub repositories.' : ''}</p>
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${escape(consent.handle)}">
<label>Owner access key <input name="key" type="password" autocomplete="off" required></label>
<button name="decision" value="approve">Authorize</button><button name="decision" value="deny" formnovalidate>Deny</button></form></html>`, { headers: consent.headers });
    } catch { return error('Unable to start authorization. Return to ChatGPT and try again.', 400); }
  }
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (request.headers.get('origin') !== new URL(request.url).origin) return error('Origin denied', 403);
  if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return error('Unsupported form type', 415);
  if (Number(request.headers.get('content-length') || 0) > 8192) return error('Form too large', 413);
  try {
    const form = await request.formData();
    const handle = String(form.get('handle') || '');
    if (form.get('decision') === 'deny') {
      const denied = await oauth.denyConsent(request, handle);
      denied.headers.set('Referrer-Policy', 'no-referrer');
      return new Response(null, { status: 302, headers: denied.headers });
    }
    if (form.get('decision') !== 'approve' || !await validOwnerKey(form.get('key'), env.STORYWEAVE_OWNER_KEY))
      return error('Authorization denied.', 403);
    const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
    if (!allowedRequest(approved.request, env)) return error('Unsupported callback or PKCE request.', 400);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId: 'owner', metadata: {}, scope: [SCOPE], props: { userId: 'owner', provisioning: env.STORYWEAVE_PROVISIONING === 'enabled' }
    });
    approved.headers.set('Location', redirectTo);
    approved.headers.set('Referrer-Policy', 'no-referrer');
    return new Response(null, { status: 302, headers: approved.headers });
  } catch { return error('Authorization failed or expired. Return to ChatGPT and try again.', 400); }
}
