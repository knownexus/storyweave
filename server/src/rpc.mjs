import { StoryError } from './errors.mjs';
import { availableTools, storyConfig } from './stories.mjs';
import { validateArgs } from './validate.mjs';

export const SERVER_INFO = { name: 'Storyweave', version: '0.2.0' };
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const err = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const text = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });

/**
 * Handle one JSON-RPC message. Returns the response object, or null for notifications.
 * Host-neutral: the caller supplies env (STORYWEAVE_REPO, GITHUB_TOKEN, ...) and a fetch implementation.
 */
export async function handleRpc(rpc, { env = {}, fetcher = fetch } = {}) {
  if (rpc?.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return err(null, -32600, 'Invalid JSON-RPC request.');
  const tools = availableTools(env);
  const id = rpc.id ?? null;
  const isNotification = rpc.id === undefined;
  if (rpc.method.startsWith('notifications/')) return null;
  switch (rpc.method) {
    case 'initialize': {
      const wanted = rpc.params?.protocolVersion;
      return ok(id, {
        protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: tools.map(({ run, catalogTool, ...definition }) => definition) });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === rpc.params?.name);
      if (!tool) return err(id, -32602, 'Unknown tool.');
      if (isNotification && tool.catalogTool) return null;
      const args = rpc.params.arguments ?? {};
      try {
        validateArgs(tool.inputSchema, args);
        const config = tool.catalogTool ? env : await storyConfig(env, args.story_id, fetcher);
        return ok(id, text(await tool.run(config, fetcher, args)));
      } catch (e) {
        return ok(id, text(errorResult(tool.name, e), true));
      }
    }
    default:
      return isNotification ? null : err(id, -32601, 'Method not found.');
  }
}

/**
 * The tool-error payload. `retryable: true` means the same call may be sent once more as-is;
 * anything else needs the cause fixed first. Every failure is logged with a short request_id
 * the owner can quote; logs carry codes and stack frames, never canon text, drafts or tokens.
 */
export function errorResult(toolName, e) {
  const request_id = crypto.randomUUID().slice(0, 8);
  if (e instanceof StoryError) {
    // e.diagnostic (failed GitHub writes) is sanitized at construction and logged only, never returned.
    console.error(JSON.stringify({ request_id, tool: toolName, code: e.code, retryable: e.retryable === true, ...(e.diagnostic ? { github: e.diagnostic } : {}) }));
    return {
      status: 'ERROR', code: e.code, message: e.message, retryable: e.retryable === true,
      ...(e.retry_after_s !== undefined ? { retry_after_s: e.retry_after_s } : {}),
      ...(e.details ? { details: e.details } : {}),
      request_id,
    };
  }
  const frames = String(e?.stack ?? '').split('\n').slice(1, 6).map((l) => l.trim());
  console.error(JSON.stringify({ request_id, tool: toolName, code: 'INTERNAL', error: e?.name ?? typeof e, frames }));
  return { status: 'ERROR', code: 'INTERNAL', message: `Unexpected server error (request ${request_id}).`, retryable: false, request_id };
}
