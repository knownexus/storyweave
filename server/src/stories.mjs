import { fail } from './errors.mjs';
import { loadConfig } from './config.mjs';
import { sceneContext } from './scene.mjs';
import { canon, tools } from './tools.mjs';

const storyId = { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,47}$' };

function catalog(env) {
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
  return data;
}

export function storyConfig(env, id) {
  if (env.STORYWEAVE_STORIES === undefined) return loadConfig(env);
  const stories = catalog(env);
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
    const { status, canon, mode, grounding_sha, scene, current_chapter, pending_ledger_entries } = result;
    return { status, canon, mode, grounding_sha, scene, current_chapter, pending: pending_ledger_entries.length };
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
        confirm_story: { ...storyId, description: 'Repeat story_id only after explicit owner approval to write.' },
      } : {}) },
    },
    async run(config, fetcher, { story_id, confirm_story, ...args }) {
      if (write && (args.apply || tool.name === 'save_checkpoint' || tool.name === 'advance_transcript' && args.enabled)
          && confirm_story !== story_id) fail('CONFIRM_STORY', 'Confirm the destination story before saving.');
      return { ...await tool.run(config, fetcher, args), story_id };
    },
  };
});

const multi = [{
  name: 'list_stories', description: 'List available story IDs.', annotations: read,
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  run: env => ({ stories: Object.keys(catalog(env)).sort() }),
}, ...scoped];

export const availableTools = env => env.STORYWEAVE_STORIES === undefined ? tools : multi;
