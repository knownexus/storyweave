import { fail } from './errors.mjs';
import { request } from './github.mjs';

const encoder = new TextEncoder();

export function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const b64url = (bytes) => toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const unb64url = (s) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

async function hmacKey(config, purpose) {
  return crypto.subtle.importKey('raw', encoder.encode(`${config.planSecret}\nstoryweave/${purpose}/v1`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** Sign a plan so it cannot be edited between prepare and save. Never contains a GitHub token. */
export async function seal(config, purpose, data, seconds = 3600) {
  const payload = b64url(encoder.encode(JSON.stringify({ ...data, v: 1, purpose, expires: Date.now() + seconds * 1000 })));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(config, purpose), encoder.encode(payload));
  return `${payload}.${b64url(new Uint8Array(sig))}`;
}

export async function open(config, purpose, token) {
  const bad = () => fail('PLAN_INVALID', 'The plan token is not valid for this server; prepare the checkpoint again.');
  if (typeof token !== 'string' || token.length > 1_000_000) bad();
  const parts = token.split('.');
  if (parts.length !== 2) bad();
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await hmacKey(config, purpose), unb64url(parts[1]), encoder.encode(parts[0]));
  } catch {
    bad();
  }
  if (!ok) bad();
  const data = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
  if (data.v !== 1 || data.purpose !== purpose) bad();
  if (typeof data.expires !== 'number' || data.expires < Date.now()) fail('PLAN_EXPIRED', 'The plan expired; prepare the checkpoint again.');
  if (data.repo !== config.repo || data.branch !== config.branch) fail('PLAN_INVALID', 'The plan was prepared for a different repository or branch.');
  return data;
}

/**
 * One authenticated GitHub mutation. 409/422 -> WRITE_CONFLICT; callers decide what that means.
 * Creating git blobs, trees and commits is safe to repeat (nothing is reachable until the ref
 * moves), so those retry; a ref update or contents PUT is sent once, and a lost answer becomes
 * WRITE_OUTCOME_UNKNOWN for the caller to resolve by re-reading.
 */
export async function mutate(config, fetcher, path, method, body) {
  const repeatable = method === 'POST' && /^git\/(blobs|trees|commits)$/.test(path);
  let r;
  try {
    r = await request(config, fetcher, path, { method, body, token: config.writeToken, retry: repeatable });
  } catch (e) {
    if (repeatable) throw e;
    fail('WRITE_OUTCOME_UNKNOWN', 'GitHub did not answer the write; its outcome is unknown until the branch is re-read.');
  }
  if (r.status === 409 || r.status === 422) fail('WRITE_CONFLICT', 'GitHub rejected the write because the target changed or already exists.');
  if (r.status === 401) fail('GITHUB_AUTH_FAILED', 'GitHub rejected the write token.');
  if (r.status === 403 || r.status === 404) fail('GITHUB_WRITE_DENIED', 'The token cannot write to the canon repository (needs Contents read/write).');
  if (!r.ok) fail('GITHUB_UNAVAILABLE', `GitHub write failed (${r.status}).`);
  return r.json();
}

/** The branch head as GitHub sees it now (never cached). */
export async function branchHead(config, fetcher) {
  const r = await request(config, fetcher, `git/ref/heads/${config.branch}`, { token: config.writeToken });
  if (!r.ok) fail('GITHUB_UNAVAILABLE', `Could not re-read the branch (${r.status}).`);
  return (await r.json()).object?.sha ?? null;
}
