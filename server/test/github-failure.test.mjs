import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { loadConfig } from '../src/config.mjs';
import { mutate } from '../src/write.mjs';
import { sanitize } from '../src/github-failure.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';

const READ = 'ghp_readTOKEN1234567890abcdef';
const WRITE = 'github_pat_writeTOKEN_1234567890abcdef';
const BASE = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: READ, STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const DEDICATED = { ...BASE, GITHUB_WRITE_TOKEN: WRITE };
const tail = [{ role: 'user', text: 'a new line of story' }, { role: 'assistant', text: 'and its reply' }];

const githubError = (status, message, headers = {}) =>
  new Response(JSON.stringify({ message, documentation_url: 'https://docs.github.com/rest' }), {
    status, headers: { 'x-github-request-id': 'ABCD:1234:5678', ...headers },
  });

/** Run capture_visible_tail with every contents PUT answered by `respond`; collect the log lines. */
async function capture(t, env, respond) {
  const g = fakeGithub({ ...FILES });
  const puts = [];
  const fetcher = (url, init = {}) => {
    if (init.method === 'PUT' && url.includes('/contents/')) { puts.push(init.headers.Authorization); return respond(); }
    return g.fetcher(url, init);
  };
  const logs = [];
  t.mock.method(console, 'error', (line) => logs.push(line));
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'capture_visible_tail', arguments: { visible_tail: tail, apply: true } } }, { env, fetcher });
  return { v: r.result.structuredContent, puts, logs, log: JSON.parse(logs.at(-1) ?? '{}') };
}

function assertNoSecrets(...texts) {
  for (const text of texts) {
    for (const secret of [READ, WRITE]) assert.ok(!String(text).includes(secret), `leaked ${secret.slice(0, 8)}… in ${text}`);
    assert.doesNotMatch(String(text), /Bearer (?!\[REDACTED\])/);
    assert.doesNotMatch(String(text), /authorization/i);
  }
}

test('config names the selected write credential, never its value', () => {
  assert.equal(loadConfig(DEDICATED).writeCredential, 'GITHUB_WRITE_TOKEN');
  assert.equal(loadConfig(BASE).writeCredential, 'GITHUB_TOKEN_FALLBACK');
  assert.equal(loadConfig({ ...BASE, GITHUB_WRITE_TOKEN: '   ' }).writeCredential, 'GITHUB_TOKEN_FALLBACK');
});

test('403 with the read token as fallback: denied, credential source reported and logged without secrets', async (t) => {
  const { v, puts, logs, log } = await capture(t, BASE, () => githubError(403, 'Resource not accessible by personal access token', { 'x-accepted-github-permissions': 'contents=write' }));
  assert.equal(puts[0], `Bearer ${READ}`, 'the fallback really authenticates with GITHUB_TOKEN');
  assert.equal(v.code, 'GITHUB_WRITE_DENIED');
  assert.equal(v.retryable, false);
  assert.deepEqual(v.details, { http_status: 403, reason: 'token_lacks_contents_write', credential_source: 'GITHUB_TOKEN_FALLBACK', github_request_id: 'ABCD:1234:5678', accepted_permissions: 'contents=write' });
  assert.match(v.message, /GITHUB_WRITE_TOKEN is not set/);
  assert.equal(log.request_id, v.request_id);
  assert.equal(log.code, 'GITHUB_WRITE_DENIED');
  assert.equal(log.github.method, 'PUT');
  assert.match(log.github.endpoint, /^repos\/o\/n\/contents\/canons\/MAIN\/transcripts\/live\/captures\/CAP-MN-\d{8}-\d{6}\.md$/);
  assert.equal(log.github.http_status, 403);
  assert.equal(log.github.github_request_id, 'ABCD:1234:5678');
  assert.equal(log.github.credential_source, 'GITHUB_TOKEN_FALLBACK');
  assert.equal(log.github.github_message, 'Resource not accessible by personal access token');
  assert.ok(!('github' in v) && !('diagnostic' in v), 'diagnostics stay in the log');
  assertNoSecrets(JSON.stringify(v), ...logs);
});

test('404 on write with a dedicated token: the token cannot see the repository', async (t) => {
  const { v, puts, log } = await capture(t, DEDICATED, () => githubError(404, 'Not Found'));
  assert.equal(puts[0], `Bearer ${WRITE}`);
  assert.equal(v.code, 'GITHUB_WRITE_DENIED');
  assert.equal(v.details.reason, 'repository_not_visible_to_token');
  assert.equal(v.details.credential_source, 'GITHUB_WRITE_TOKEN');
  assert.doesNotMatch(v.message, /not set/);
  assert.equal(log.github.http_status, 404);
});

test('403 variants: SSO, archived repository, unexplained', async (t) => {
  for (const [message, reason] of [
    ['Resource protected by organization SAML enforcement. You must grant your Personal Access token access to this organization.', 'sso_authorization_required'],
    ['Repository was archived so is read-only.', 'repository_archived'],
    ['Forbidden', 'forbidden'],
  ]) {
    const { v } = await capture(t, DEDICATED, () => githubError(403, message));
    assert.equal(v.code, 'GITHUB_WRITE_DENIED', message);
    assert.equal(v.details.reason, reason, message);
  }
});

test('ruleset or branch protection on the capture PUT is GITHUB_WRITE_BLOCKED, not a sequence conflict', async (t) => {
  for (const [status, message] of [[409, 'Repository rule violations found'], [422, 'Protected branch update failed for refs/heads/main.'], [403, 'Changes must be made through a pull request.']]) {
    const { v, puts } = await capture(t, DEDICATED, () => githubError(status, message));
    assert.equal(v.code, 'GITHUB_WRITE_BLOCKED', message);
    assert.equal(v.details.reason, 'branch_protection_or_ruleset');
    assert.equal(puts.length, 1, 'no retries on other sequence numbers');
  }
});

test('401 is an auth failure; 5xx on the capture PUT stays retryable', async (t) => {
  const auth = (await capture(t, DEDICATED, () => githubError(401, 'Bad credentials'))).v;
  assert.equal(auth.code, 'GITHUB_AUTH_FAILED');
  assert.equal(auth.details.reason, 'token_rejected');
  const down = (await capture(t, DEDICATED, () => githubError(500, 'Server Error'))).v;
  assert.equal(down.code, 'GITHUB_UNAVAILABLE');
  assert.equal(down.retryable, true);
});

test('a GitHub body echoing a token is redacted in the log and the result', async (t) => {
  const { v, logs } = await capture(t, DEDICATED, () => githubError(403, `Resource not accessible by personal access token ${WRITE} Bearer ${READ} ghs_abcdefghijklmnop`));
  assert.equal(v.code, 'GITHUB_WRITE_DENIED');
  assertNoSecrets(JSON.stringify(v), ...logs);
  assert.doesNotMatch(logs.join('\n'), /ghs_abcdefghijklmnop/);
  assert.equal(sanitize('x'.repeat(1000)).length, 301);
  assert.equal(sanitize('line\nbreak\u0000'), 'line break');
});

test('mutate: protected ref update is blocked; a stale fast-forward stays a conflict; 5xx is not retryable', async () => {
  const config = loadConfig(DEDICATED);
  const answer = (r) => async () => r;
  await assert.rejects(mutate(config, answer(githubError(422, 'Protected branch update failed for refs/heads/main.')), 'git/refs/heads/main', 'PATCH', { sha: 'x' }),
    (e) => e.code === 'GITHUB_WRITE_BLOCKED' && e.diagnostic.method === 'PATCH' && e.diagnostic.endpoint === 'repos/o/n/git/refs/heads/main');
  await assert.rejects(mutate(config, answer(githubError(422, 'Update is not a fast forward')), 'git/refs/heads/main', 'PATCH', { sha: 'x' }),
    { code: 'WRITE_CONFLICT' });
  await assert.rejects(mutate(config, answer(githubError(403, 'Resource not accessible by personal access token')), 'git/blobs', 'POST', {}),
    (e) => e.code === 'GITHUB_WRITE_DENIED' && e.details.credential_source === 'GITHUB_WRITE_TOKEN');
  await assert.rejects(mutate(config, answer(githubError(502, 'Bad Gateway')), 'git/refs/heads/main', 'PATCH', { sha: 'x' }),
    (e) => e.code === 'GITHUB_UNAVAILABLE' && e.retryable !== true);
});
