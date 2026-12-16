import { handleRpc } from './rpc.mjs';
import { Snapshot } from './snapshot.mjs';
import { loadConfig } from './config.mjs';
import { parseRegistry } from './registry.mjs';
import { tools } from './tools.mjs';

const HEADERS = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const MAX_BODY = 1_000_000;
const json = (data, status = 200) => Response.json(data, { status, headers: HEADERS });

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('empty');
  const parts = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) throw new Error('too large');
    parts.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.length;
  }
  return JSON.parse(new TextDecoder().decode(body));
}

/** POST /mcp: stateless JSON-RPC. Works as a Cloudflare Worker fetch handler or behind node:http. */
export async function handleMcp(request, env, fetcher = fetch) {
  if (request.method !== 'POST') return json({ error: 'Use stateless JSON-RPC POST /mcp.' }, 405);
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return json({ error: 'Origin denied.' }, 403);
  let rpc;
  try {
    rpc = await readBody(request);
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid or oversized JSON.' } }, 400);
  }
  const response = await handleRpc(rpc, { env, fetcher });
  return response ? json(response) : new Response(null, { status: 202, headers: HEADERS });
}

/** GET /status: verifies GitHub access and the registry without returning canon text. */
export async function handleStatus(request, env, fetcher = fetch) {
  if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
  try {
    const config = loadConfig(env);
    const s = await Snapshot.open(config, fetcher);
    const registry = parseRegistry((await s.read('control/branch_registry.yaml')).text);
    return json({ github: 'connected', repo: config.repo, pinned_sha: s.sha, primary: registry.primary, canons: Object.keys(registry.branches), mcp: 'healthy', tool_count: tools.length });
  } catch (e) {
    return json({ github: e.code === 'GITHUB_NOT_CONFIGURED' ? 'not configured' : 'unavailable', code: e.code ?? 'INTERNAL', mcp: 'healthy', tool_count: tools.length });
  }
}

/** Cloudflare Worker entry: export default { fetch }. */
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/mcp') return handleMcp(request, env);
    if (pathname === '/status') return handleStatus(request, env);
    return json({ error: 'Not found' }, 404);
  },
};
