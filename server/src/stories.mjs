import { fail } from './errors.mjs';
import { loadConfig } from './config.mjs';
import { sceneContext } from './scene.mjs';
import { canon, tools } from './tools.mjs';
import { storyId, registrations, registeredConfig, provisioningTools } from './provision.mjs';

async function catalog(env) {
  let data;
  try { data = JSON.parse(env.STORYWEAVE_STORIES); } catch { /* fail closed below */ }
  const invalid = () => fail('CONFIG_STORIES', 'Configure distinct story IDs and owner/repository names.');
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid();
  const seen = new Set();
  for (const [id, repo] of Object.entries(data)) {
    if (!new RegExp(storyId.pattern).test(id) || typeof repo !== 'string' ||
        !/^[a-z0-9-]+\/[a-z0-9_-][a-z0-9_.-]*$/i.test(repo) || /\.git$/i.test(repo) ||
        seen.has(repo.toLowerCase())) invalid();
    seen.add(repo.toLowerCase());
  }
  const rows = await registrations(env);
  if (rows.some(row => Object.hasOwn(data, row.story_id) || seen.has(row.repo.toLowerCase()))) {
    fail('STORY_CONFLICT', 'Static and registered stories overlap.');
  }
  return { fixed: data, rows };
}

export async function storyConfig(env, id, fetcher) {
  if (env.STORYWEAVE_STORIES === undefined) return loadConfig(env);
  const { fixed: stories, rows } = await catalog(env);
  const row = rows.find(r => r.story_id === id);
  if (row && !row.active) fail('STORY_PENDING', 'Finish registration before opening this story.');
  if (row) return registeredConfig(env, row, fetcher);
  if (!Object.hasOwn(stories, id)) fail('UNKNOWN_STORY', 'Choose a story_id from list_stories.');
  return loadConfig({ ...env, STORYWEAVE_REPO: stories[id] });
}

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
const navigation = ['open_story', 'switch_story', 'get_story_status'].map(name => ({
  name,
  description: name === 'get_story_status' ? 'Summarize saved progress.' :
    'Load the latest scene. Use the returned story_id on every subsequent call in this chat.',
  annotations: read,
  inputSchema: { type: 'object', properties: { canon }, additionalProperties: false },
  async run(config, fetcher, args) {
    const result = await sceneContext(config, fetcher, args);
    if (name !== 'get_story_status') return result;
    const { status, canon, mode, grounding_sha, scene, current_chapter, pending_ledger_entries, backlog } = result;
    return { status, canon, mode, grounding_sha, scene, current_chapter, backlog, pending: pending_ledger_entries.length };
  },
}));

const scoped = [...navigation, ...tools].map(tool => {
  const schema = tool.inputSchema;
  const write = !tool.annotations.readOnlyHint;
  return {
    ...tool,
    inputSchema: {
      ...schema, required: [...(schema.required ?? []), 'story_id'],
      properties: { ...schema.properties, story_id: storyId, ...(write ? {
        confirm_story: { ...storyId, description: 'Repeat story_id once the owner has approved this write. A request naming the job ("import these", "checkpoint", "sync") approves every save it needs.' },
      } : {}) },
    },
    async run(config, fetcher, { story_id, confirm_story, ...args }) {
      const preview = Object.hasOwn(schema.properties, 'apply') && !args.apply;
      const paused = tool.name === 'advance_transcript' && !args.enabled;
      if (write && !preview && !paused && confirm_story !== story_id) {
        fail('CONFIRM_STORY', 'Confirm the destination story before saving.');
      }
      return { ...await tool.run(config, fetcher, args), story_id };
    },
  };
});

const multi = [{
  name: 'list_stories', catalogTool: true, description: 'List available story IDs.', annotations: read,
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  async run(env) {
    const { fixed, rows } = await catalog(env);
    const pending = rows.filter(row => !row.active).map(row => row.story_id).sort();
    return { ...(pending.length ? { pending } : {}), stories: [...Object.keys(fixed), ...rows.filter(row => row.active).map(row => row.story_id)].sort() };
  },
}, ...scoped];

const managed = [...multi, ...provisioningTools(catalog)];
export function availableTools(env) {
  if (env.STORYWEAVE_STORIES === undefined) return tools;
  return env.STORYWEAVE_DB && env.STORYWEAVE_PROVISIONING === 'enabled' ? managed : multi;
}
