import { StoryError } from './errors.mjs';

/**
 * Classify a failed GitHub write and describe it without leaking secrets.
 *
 * The returned StoryError carries two extras:
 *   details     client-safe: http_status, reason, credential_source, github_request_id,
 *               accepted_permissions. Returned in the tool result.
 *   diagnostic  log-only: adds method, endpoint (no query string), GitHub's sanitized message,
 *               documentation_url and the classic token scopes header. Never returned to the client.
 * Neither contains a token, an Authorization header or request bodies (canon text).
 */

const BODY_LIMIT = 4096;
const TEXT_LIMIT = 300;
// Branch protection and repository rulesets (GitHub answers 403, 409 or 422 for these).
const RULES = /repository rule violation|rule violations? found|protected branch|required status check|must be made through a pull request|cannot (?:update|push to) (?:this )?protected|push declined/i;
const TOKEN_LIKE = /\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g;

/** Remove anything token-shaped, the configured secrets themselves and control characters; bound the length. */
export function sanitize(value, secrets = []) {
  if (value === undefined || value === null) return null;
  let s = String(value);
  for (const secret of secrets) if (secret && secret.length >= 4) s = s.split(secret).join('[REDACTED]');
  s = s.replace(TOKEN_LIKE, '[REDACTED]').replace(/\b(Bearer|token|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]');
  s = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return s.length > TEXT_LIMIT ? `${s.slice(0, TEXT_LIMIT)}…` : s;
}

/** GitHub's error body: message, documentation_url and nested error messages (rule violations live there). */
async function readBody(response) {
  let raw = '';
  try { raw = (await response.text()).slice(0, BODY_LIMIT); } catch { return {}; }
  try {
    const j = JSON.parse(raw);
    const nested = Array.isArray(j?.errors)
      ? j.errors.map((e) => (typeof e === 'string' ? e : e?.message ?? e?.code)).filter(Boolean).join('; ')
      : '';
    return { message: [j?.message, nested].filter(Boolean).join(' — '), documentation_url: j?.documentation_url };
  } catch {
    return { message: raw };
  }
}

/** Which secret authenticated the write: the dedicated write token, or the read token as fallback. */
export function credentialSource(config) {
  return config.writeCredential ?? (config.writeToken && config.writeToken !== config.token ? 'GITHUB_WRITE_TOKEN' : 'GITHUB_TOKEN_FALLBACK');
}

function reasonFor(status, message) {
  if (status === 401) return { code: 'GITHUB_AUTH_FAILED', reason: 'token_rejected' };
  if ((status === 403 || status === 409 || status === 422) && RULES.test(message)) return { code: 'GITHUB_WRITE_BLOCKED', reason: 'branch_protection_or_ruleset' };
  if (status === 403) {
    if (/saml|single sign-on|\bsso\b/i.test(message)) return { code: 'GITHUB_WRITE_DENIED', reason: 'sso_authorization_required' };
    if (/archived/i.test(message)) return { code: 'GITHUB_WRITE_DENIED', reason: 'repository_archived' };
    if (/not accessible by (?:personal access token|integration)|permission|push access/i.test(message)) return { code: 'GITHUB_WRITE_DENIED', reason: 'token_lacks_contents_write' };
    return { code: 'GITHUB_WRITE_DENIED', reason: 'forbidden' };
  }
  // GitHub hides a private repository from a token that was not granted it.
  if (status === 404) return { code: 'GITHUB_WRITE_DENIED', reason: 'repository_not_visible_to_token' };
  if (status === 409 || status === 422) return { code: 'WRITE_CONFLICT', reason: 'conflict' };
  return { code: 'GITHUB_UNAVAILABLE', reason: 'github_error' };
}

const MESSAGES = {
  token_rejected: 'GitHub rejected the write token (expired, revoked or malformed).',
  branch_protection_or_ruleset: 'A branch protection rule or repository ruleset blocked the write. Storyweave does not bypass repository protections.',
  sso_authorization_required: 'The write token is not authorized for the organization\'s SAML single sign-on.',
  repository_archived: 'The canon repository is archived and read-only.',
  token_lacks_contents_write: 'The write token lacks Contents read/write permission on the canon repository.',
  forbidden: 'GitHub refused the write (403).',
  repository_not_visible_to_token: 'The write token cannot see the canon repository (404): grant the token access to this repository.',
  conflict: 'GitHub rejected the write because the target changed or already exists.',
};

/**
 * Build the StoryError for a non-OK write response. Reads the response body (bounded).
 * @param {{method:string, endpoint:string, retryable5xx?:boolean}} where  HTTP method and request URL or
 *   path; retryable5xx only for writes whose outcome the caller can re-check (a lost ref update cannot be).
 */
export async function writeFailure(config, response, { method, endpoint, retryable5xx = false }) {
  const body = await readBody(response);
  const secrets = [config.token, config.writeToken, config.planSecret];
  const message = sanitize(body.message, secrets) ?? '';
  const { code, reason } = reasonFor(response.status, message);
  const source = credentialSource(config);
  const h = response.headers;
  const details = {
    http_status: response.status,
    reason,
    credential_source: source,
    github_request_id: sanitize(h?.get('x-github-request-id'), secrets),
    accepted_permissions: sanitize(h?.get('x-accepted-github-permissions'), secrets),
  };
  let text = code === 'GITHUB_UNAVAILABLE' ? `GitHub write failed (${response.status}).` : MESSAGES[reason];
  if (source === 'GITHUB_TOKEN_FALLBACK' && (code === 'GITHUB_WRITE_DENIED' || code === 'GITHUB_AUTH_FAILED')) {
    text += ' GITHUB_WRITE_TOKEN is not set, so the write used GITHUB_TOKEN (the read credential).';
  }
  const error = new StoryError(code, text, details, { retryable: retryable5xx && code === 'GITHUB_UNAVAILABLE' && response.status >= 500 });
  error.diagnostic = {
    ...details,
    method,
    endpoint: sanitize((/^https:\/\//.test(endpoint) ? String(endpoint).replace(/^https:\/\/api\.github\.com\//, '') : `repos/${config.repo}/${endpoint}`).split('?')[0], secrets),
    github_message: message || null,
    documentation_url: sanitize(body.documentation_url, secrets),
    token_scopes: sanitize(h?.get('x-oauth-scopes'), secrets),
  };
  return error;
}
