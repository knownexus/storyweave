// Only explicitly reviewed reads are available to the personal GPT.
import { readBody } from './http.mjs';
import { handleRpc, SERVER_INFO } from './rpc.mjs';
import { availableTools } from './stories.mjs';

const reads = new Set([
  'list_stories', 'open_story', 'switch_story', 'get_story_status', 'get_scene_context',
  'continuity_lookup', 'read_transcript', 'get_knowledge_context', 'validate_draft', 'list_plot_points',
]);
const json = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
});

function actions(env) {
  return availableTools(env).filter(t => reads.has(t.name) && t.annotations.readOnlyHint);
}

function schema(env) {
  const paths = {};
  for (const { name, description, inputSchema } of actions(env)) {
    const method = name === 'list_stories' ? 'get' : 'post';
    const operation = {
      operationId: name, description: description.slice(0, 300), 'x-openai-isConsequential': false,
      security: [{ bearerAuth: [] }],
      responses: { 200: { description: 'Storyweave result', content: {
        'application/json': { schema: { type: 'object', additionalProperties: true } },
      } } },
    };
    if (method === 'post') operation.requestBody = {
      required: true, content: { 'application/json': { schema: inputSchema } },
    };
    paths['/actions/' + name] = { [method]: operation };
  }
  return {
    openapi: '3.1.0', info: { title: 'Storyweave', version: SERVER_INFO.version },
    servers: [{ url: env.STORYWEAVE_ORIGIN }], paths,
    components: { schemas: {}, securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
  };
}

export async function handleActions(request, env, fetcher = fetch) {
  const { origin, pathname } = new URL(request.url);
  if (origin !== env.STORYWEAVE_ORIGIN) return json({ error: 'Forbidden' }, 403);
  if (pathname === '/openapi.json' && request.method === 'GET') return json(schema(env));
  const key = env.STORYWEAVE_ACTIONS_KEY;
  const supplied = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/i)?.[1];
  const encoder = new TextEncoder();
  if (!supplied || typeof key !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(key) ||
      key.length !== supplied.length || !crypto.subtle.timingSafeEqual(encoder.encode(key), encoder.encode(supplied))) {
    return json({ error: 'Unauthorized' }, 401);
  }
  const tool = actions(env).find(t => pathname === '/actions/' + t.name);
  if (!tool) return json({ error: 'Unknown action' }, 404);
  const method = tool.name === 'list_stories' ? 'GET' : 'POST';
  if (request.method !== method) return json({ error: 'Method not allowed' }, 405);
  let args = {};
  if (method === 'POST') {
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return json({ error: 'Expected JSON' }, 415);
    }
    try { args = await readBody(request); }
    catch { return json({ error: 'Invalid or oversized JSON' }, 400); }
  }
  const { result } = await handleRpc({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.name, arguments: args },
  }, { env: { ...env, STORYWEAVE_CHECKPOINT_WRITES: 'disabled' }, fetcher });
  return json(result.structuredContent, result.isError ? 400 : 200);
}
