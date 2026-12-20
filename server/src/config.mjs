import { fail } from './errors.mjs';

/**
 * Server configuration from the environment (never from canon text):
 *   STORYWEAVE_REPO    "owner/name" of the canon repository (required)
 *   STORYWEAVE_BRANCH  canonical ref, default "main"
 *   GITHUB_TOKEN       read-only Contents token (required for reads)
 *   STORYWEAVE_CHECKPOINT_WRITES  "enabled" turns on the write tools (default: off)
 *   GITHUB_WRITE_TOKEN optional Contents read/write token used only by write tools
 *   STORYWEAVE_PLAN_SECRET optional secret that signs checkpoint plans (default: derived from the write token)
 */
export function loadConfig(env = {}) {
  const repo = String(env.STORYWEAVE_REPO ?? '').trim();
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
    fail('CONFIG_REPO', 'Set STORYWEAVE_REPO to "owner/name" of the canon repository.');
  }
  const branch = String(env.STORYWEAVE_BRANCH ?? 'main').trim();
  if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes('..')) fail('CONFIG_BRANCH', 'STORYWEAVE_BRANCH is not a valid branch name.');
  const token = String(env.GITHUB_TOKEN ?? '').trim();
  if (!token) fail('GITHUB_NOT_CONFIGURED', 'Configure the server-side GITHUB_TOKEN secret with read-only Contents access.');
  const writesEnabled = !/^knownexus\/storyweave(?:\.git)?$/i.test(repo) && String(env.STORYWEAVE_CHECKPOINT_WRITES ?? '').trim() === 'enabled';
  const dedicated = String(env.GITHUB_WRITE_TOKEN ?? '').trim();
  const writeToken = dedicated || token;
  // Which secret writes authenticate with, for diagnostics (the name, never the value).
  const writeCredential = dedicated ? 'GITHUB_WRITE_TOKEN' : 'GITHUB_TOKEN_FALLBACK';
  const planSecret = String(env.STORYWEAVE_PLAN_SECRET ?? '').trim() || writeToken;
  return { repo, branch, token, writesEnabled, writeToken, writeCredential, planSecret };
}
