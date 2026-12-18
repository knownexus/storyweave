import { StoryError } from './errors.mjs';

/**
 * One GitHub REST call with a timeout and bounded retries. Story-neutral: shared by the
 * Storyweave server and (copied) the Pathweave plugin. Never logs or returns tokens.
 *
 * Retried (when `retry` is true): network errors and timeouts, 500/502/503/504, 429, and
 * secondary rate limits (403 with Retry-After or x-ratelimit-remaining: 0). Retry-After is
 * honoured up to MAX_WAIT_MS in total; a longer wait fails fast with retry_after_s so the
 * caller can tell the owner when to try again. Every other status is returned to the caller.
 */
export const ATTEMPTS = 3;
export const TIMEOUT_MS = 20_000;
export const MAX_WAIT_MS = 8_000;
const RETRY_STATUS = new Set([500, 502, 503, 504]);

/** Codes a client may retry once as-is. */
export const RETRYABLE = new Set(['GITHUB_UNAVAILABLE', 'GITHUB_TIMEOUT', 'GITHUB_RATE_LIMITED']);

let sleeper = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Tests replace the delay function; production never calls this. */
export function setSleep(fn) {
  const previous = sleeper;
  sleeper = fn;
  return previous;
}

function retryable(code, message, extra = {}) {
  return new StoryError(code, message, undefined, { retryable: true, ...extra });
}

/** Seconds GitHub asks us to wait, or null when the response is not a rate limit. */
export function rateLimitWait(response, now = Date.now()) {
  const h = response.headers;
  const after = Number(h.get('retry-after'));
  if (Number.isFinite(after) && after >= 0 && h.get('retry-after') !== null) return after;
  if (h.get('x-ratelimit-remaining') === '0') {
    const reset = Number(h.get('x-ratelimit-reset'));
    return Number.isFinite(reset) ? Math.max(0, Math.ceil(reset - now / 1000)) : 60;
  }
  return response.status === 429 ? 60 : null;
}

function backoff(attempt) {
  return 250 * 3 ** (attempt - 1) * (0.75 + Math.random() * 0.5);
}

/**
 * @param {object} opts
 *   token, userAgent: request identity; method/body as for fetch (body is JSON-encoded);
 *   retry: whether failures may be retried (default: GET only).
 * @returns {Promise<Response>} any non-retryable response, including 4xx, for the caller to map.
 */
export async function request(config, fetcher, path, opts = {}) {
  const { method = 'GET', body, token = config.token, userAgent = 'Storyweave-MCP', retry = method === 'GET', timeoutMs = TIMEOUT_MS } = opts;
  const url = path.startsWith('https://') ? path : `https://api.github.com/repos/${config.repo}/${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': userAgent,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const attempts = retry ? ATTEMPTS : 1;
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetcher(url, {
        method,
        redirect: 'manual',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      if (attempt < attempts) {
        const ms = backoff(attempt);
        waited += ms;
        await sleeper(ms);
        continue;
      }
      throw retryable(timedOut ? 'GITHUB_TIMEOUT' : 'GITHUB_UNAVAILABLE',
        timedOut ? `GitHub did not answer within ${timeoutMs / 1000} s.` : 'GitHub could not be reached.');
    }
    const limitWait = response.status === 429 || response.status === 403 ? rateLimitWait(response) : null;
    const transient = RETRY_STATUS.has(response.status) || limitWait !== null;
    if (!transient) return response;
    if (limitWait !== null) {
      const ms = limitWait * 1000;
      if (attempt >= attempts || waited + ms > MAX_WAIT_MS) {
        throw retryable('GITHUB_RATE_LIMITED', `GitHub rate limit reached; try again in about ${limitWait} s.`, { retry_after_s: limitWait });
      }
      waited += ms;
      await sleeper(ms);
      continue;
    }
    if (attempt >= attempts) return response; // caller maps the final 5xx to GITHUB_UNAVAILABLE
    const ms = backoff(attempt);
    waited += ms;
    await sleeper(ms);
  }
}

/** Map a final non-OK read response to a stable error (404 is left to the caller). */
export function readFailure(status) {
  if (status === 401) return new StoryError('GITHUB_AUTH_FAILED', 'GitHub rejected the read token.');
  if (status === 403) return new StoryError('GITHUB_ACCESS_OR_RATE_LIMIT', 'GitHub denied the read (403): the token lacks access to this repository.');
  return new StoryError('GITHUB_UNAVAILABLE', `GitHub read failed (${status}). No cached canon substituted.`, undefined, { retryable: status >= 500 });
}

/** Concurrency limiter: at most `limit` tasks in flight. */
export function limiter(limit = 4) {
  let active = 0;
  const waiting = [];
  return async (task) => {
    if (active >= limit) await new Promise((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
