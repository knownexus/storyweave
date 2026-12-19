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
        if (e instanceof StoryError) return ok(id, text({ status: 'ERROR', code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) }, true));
        return ok(id, text({ status: 'ERROR', code: 'INTERNAL', message: 'Unexpected server error.' }, true));
      }
    }
    default:
      return isNotification ? null : err(id, -32601, 'Method not found.');
  }
}
