import { fail } from './errors.mjs';
import { loadConfig } from './config.mjs';
import { sceneContext } from './scene.mjs';

const TEMPLATE = 'knownexus/storyweave';
export const storyId = { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,47}$' };

function destination(env, id) {
  const owner = env.STORYWEAVE_OWNER;
  if (!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner ?? '') || !new RegExp(storyId.pattern).test(id)) {
    fail('CONFIG_OWNER', 'Configure a GitHub owner and a valid story ID.');
  }
  return owner + '/story-' + id;
}

async function github(fetcher, path, token, body) {
  if (!token) fail('GITHUB_NOT_CONFIGURED', 'Configure the required GitHub credential.');
  let response;
  try {
    response = await fetcher('https://api.github.com/repos/' + path, {
      method: body ? 'POST' : 'GET', redirect: 'manual',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'User-Agent': 'Storyweave', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (response.status === (body ? 201 : 200)) return await response.json();
  } catch { /* Do not include upstream errors, tokens or response bodies. */ }
  if (body) fail('CREATE_UNVERIFIED', 'Check GitHub before retrying. If the private repository exists, use register_story.', { http_status: response?.status });
  fail('REPO_UNAVAILABLE', 'Check repository access and wait for GitHub to finish initializing the template.');
}

function verify(info, repo, expectedId) {
  if (info?.private !== true || info.full_name?.toLowerCase() !== repo.toLowerCase() ||
      !Number.isSafeInteger(info.id) || info.id <= 0 || (expectedId !== undefined && info.id !== expectedId)) {
    fail('REPO_MISMATCH', 'Expected the original private story repository.');
  }
}

export async function registeredConfig(env, row, fetcher) {
  const repo = destination(env, row.story_id);
  if (repo.toLowerCase() !== row.repo.toLowerCase()) fail('REPO_MISMATCH', 'Registered owner changed.');
  const config = loadConfig({ ...env, STORYWEAVE_REPO: repo });
  verify(await github(fetcher, repo, config.token), repo, row.github_id);
  return config;
}

export async function registrations(env) {
  if (!env.STORYWEAVE_DB) return [];
  const { results } = await env.STORYWEAVE_DB.prepare('SELECT story_id, repo, github_id, active FROM story_repositories').all();
  return results;
}

async function provision(env, fetcher, args, create, catalog) {
  const id = args.story_id;
  const repo = destination(env, id);
  const target = { story_id: id, repo, private: true, template: TEMPLATE };
  const { fixed, rows } = await catalog(env);
  if (Object.hasOwn(fixed, id) || Object.values(fixed).some(r => r.toLowerCase() === repo.toLowerCase())) {
    fail('STORY_CONFLICT', 'This ID or repository is already configured statically.');
  }
  const existing = rows.find(row => row.story_id === id);
  if (existing?.active) {
    await registeredConfig(env, existing, fetcher);
    return { ...target, status: 'ALREADY_REGISTERED' };
  }
  if (existing && create) return { ...target, status: 'PENDING', message: 'Retry register_story.' };
  if (!args.apply) return { ...target, status: 'PREVIEW', operation: create ? 'create_and_register' : 'register' };
  if (args.confirm_repo !== repo) fail('CONFIRM_REPO', 'Confirm the exact owner/repository from the preview.');
  if (!env.GITHUB_TOKEN) fail('GITHUB_NOT_CONFIGURED', 'Configure read access before provisioning.');
  let generated;
  if (create) {
    generated = await github(fetcher, TEMPLATE + '/generate', env.STORYWEAVE_CREATE_TOKEN, {
      owner: env.STORYWEAVE_OWNER, name: 'story-' + id, private: true, include_all_branches: false,
    });
    verify(generated, repo);
  }
  const db = env.STORYWEAVE_DB;
  async function reserve(githubId) {
    await db.prepare('INSERT INTO story_repositories (story_id, repo, github_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .bind(id, repo, githubId).run();
    const stored = await db.prepare('SELECT github_id FROM story_repositories WHERE story_id = ?').bind(id).first();
    if (stored?.github_id !== githubId) fail('STORY_CONFLICT', 'The ID or repository is already registered.');
  }
  try {
    // Preserve the immutable repository ID even while GitHub is populating the template.
    if (create) await reserve(generated.id);
    const info = await github(fetcher, repo, env.GITHUB_TOKEN);
    verify(info, repo, generated?.id ?? existing?.github_id);
    if (!create && !existing && info.template_repository?.full_name?.toLowerCase() !== TEMPLATE) {
      fail('TEMPLATE_MISMATCH', 'GitHub must report knownexus/storyweave as the source template.');
    }
    await sceneContext(loadConfig({ ...env, STORYWEAVE_REPO: repo }), fetcher, {});
    if (!create && !existing) await reserve(info.id);
    const activated = await db.prepare('UPDATE story_repositories SET active = 1 WHERE story_id = ? AND github_id = ? RETURNING story_id')
      .bind(id, info.id).first();
    if (!activated) fail('STORY_CONFLICT', 'Registration changed. Check the story catalog.');
    return { ...target, status: 'REGISTERED' };
  } catch (error) {
    if (!create) throw error;
    return { ...target, status: 'CREATED_REGISTRATION_UNVERIFIED', reason: error.code ?? 'REGISTRATION_ERROR',
      message: 'Private repository created. Check read access, then retry register_story for this ID. Do not recreate.' };
  }
}

export function provisioningTools(catalog) {
  return ['create_story', 'register_story'].map(name => ({
    name, catalogTool: true,
    description: (name === 'create_story' ? 'Create a private repository from knownexus/storyweave and register it.' :
      'Register an existing private repository generated from knownexus/storyweave.') +
      ' Preview first. Only after owner approval repeat with apply true and confirm_repo matching the preview.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: name === 'register_story', openWorldHint: true },
    inputSchema: { type: 'object', additionalProperties: false, required: ['story_id'], properties: {
      story_id: storyId, apply: { type: 'boolean' }, confirm_repo: { type: 'string', maxLength: 128 },
    } },
    run: (env, fetcher, args) => provision(env, fetcher, args, name === 'create_story', catalog),
  }));
}
