import { fail } from './errors.mjs';
import { parseCapture } from './capture.mjs';
import { nameTable, norm, parseRegistryList, presentNames, resolveLocation } from './registry-yaml.mjs';
import { openCanon, parseState } from './scene.mjs';
import { Snapshot, sha256 } from './snapshot.mjs';
import { mutate, open, seal, toBase64 } from './write.mjs';

const PROTECTED = /^\*\*(?:BRANCH GUARD|Last complete safe-canon sync):/;
const LABEL = '**Scene IDs**';
const LABEL_LINE = `${LABEL} (generated from \`registry/\` by \`control/tools/scene_registry.py --write\`; edit the registry and the state lines, not this block):`;
const BLOCK = /\*\*Scene IDs\*\*[^\n]*\n\n```yaml\n([\s\S]*?)```/;
const encode = (s) => new TextEncoder().encode(s);

const plainLine = (text, max, what) => {
  if (typeof text !== 'string' || !text.trim() || text.length > max || /[\r\n\0]/.test(text) || /^\s*(#|\*\*Status:)/.test(text)) {
    fail('ENTRY_INVALID', `${what} must be one plain line of at most ${max} characters and may not look like a heading or status line.`);
  }
  return text.trim();
};

const safeTarget = (t) => typeof t === 'string' && /^[A-Za-z0-9_./-]+$/.test(t) && !t.split('/').some((x) => !x || x === '.' || x === '..');

/** Apply exact before/after replacements; every `find` must occur exactly once when it is applied. */
export function applyEdits(text, edits) {
  let out = text;
  edits.forEach((e, index) => {
    const n = e.find ? out.split(e.find).length - 1 : 0;
    if (n !== 1) fail('EDIT_NOT_UNIQUE', `State edit ${index + 1}: the text to replace must occur exactly once (found ${n}).`, { index, occurrences: n });
    out = out.replace(e.find, () => e.replace);
  });
  return out;
}

export function nextCheckpointId(prefix, date, ...texts) {
  const re = new RegExp(`${prefix}-CP-\\d{8}-(\\d{3})(?!\\d)`, 'g');
  const numbers = texts.flatMap((t) => [...t.matchAll(re)].map((m) => Number(m[1])));
  const next = Math.max(0, ...numbers) + 1;
  if (next > 999) fail('CHECKPOINT_ID_EXHAUSTED', 'Checkpoint numbers above 999 are not supported.');
  return { id: `${prefix}-CP-${date.toISOString().slice(0, 10).replaceAll('-', '')}-${String(next).padStart(3, '0')}`, number: next };
}

export function renderEntry({ id, entry, captureId }) {
  const list = (title, items) => (items.length ? `\n**${title}:**\n${items.map((i) => `- ${i}`).join('\n')}\n` : '');
  return (
    `## ${id} — ${entry.title}\n**Status:** PENDING\n\n- ${entry.summary}\n` +
    list('Changes', entry.changes) + list('Uncertainties', entry.uncertainties) +
    `\n**Targets:** ${entry.targets.length ? entry.targets.join(', ') : 'none'}\n**Source:** ${captureId}\n`
  );
}

/** The generated Scene IDs block, if the state has one. */
export function sceneBlock(text) {
  const m = BLOCK.exec(text);
  if (!m) return null;
  const line = (k) => new RegExp(`^  ${k}:\\s*(.*?)\\s*$`, 'm').exec(m[1])?.[1] ?? null;
  const present = line('present');
  return {
    checkpoint: line('checkpoint'),
    location_id: line('location_id'),
    present: present === null ? null : present.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).filter(Boolean),
    endpoint: line('endpoint'),
  };
}

/**
 * Rebuild the Scene IDs block from the state's own Location/Present lines and the registry files,
 * the way scene_registry.py --write does. Refuses what `scene_registry.py --check` would flag.
 */
export function regenerateBlock(stateText, { locations, characters }) {
  const info = parseState(stateText);
  const locNames = nameTable(locations), charNames = nameTable(characters);
  const where = info.location ? resolveLocation(locNames, info.location) : [];
  if (where.length !== 1) {
    fail('SCENE_UNRESOLVED', `The state's Location ${JSON.stringify(info.location)} must resolve to exactly one registry location (found ${where.length ? where.join(', ') : 'none'}). Use a registry name or alias, or add the location to registry/locations.yaml first.`);
  }
  const ids = new Set();
  for (const name of presentNames(info.present)) {
    const hit = charNames.get(norm(name));
    if (!hit || hit.size !== 1) fail('SCENE_UNRESOLVED', `Present name ${JSON.stringify(name)} must resolve to exactly one character in registry/characters.yaml.`);
    for (const id of hit) ids.add(id);
  }
  const body = `scene:\n  checkpoint: ${info.checkpoint}\n  location_id: ${where[0]}\n  present: [${[...ids].sort().join(', ')}]\n  endpoint: ${info.saved_endpoint}\n`;
  const pattern = /\*\*Scene IDs\*\*[^\n]*\n\n```yaml\n[\s\S]*?```\n/;
  return stateText.replace(pattern, () => `${LABEL_LINE}\n\n\`\`\`yaml\n${body}\`\`\`\n`);
}

async function registryFiles(snapshot, canon) {
  const read = async (name, key) => {
    const file = await snapshot.optional(`${canon.path}/registry/${name}`);
    return file ? parseRegistryList(file.text, key, `${canon.path}/registry/${name}`) : [];
  };
  return { locations: await read('locations.yaml', 'locations'), characters: await read('characters.yaml', 'characters') };
}

/** registry.json byte-for-byte as scene_registry.py renders it, with only `scene` replaced. */
export function updatedBundle(bundleText, block) {
  const data = JSON.parse(bundleText);
  data.scene = { checkpoint: block.checkpoint, location_id: block.location_id, present: block.present, endpoint: block.endpoint };
  return JSON.stringify(data, null, 2) + '\n';
}

function requireWrites(config) {
  if (!config.writesEnabled) fail('WRITES_DISABLED', 'Writes are off. Set STORYWEAVE_CHECKPOINT_WRITES=enabled on the server to allow checkpoints.');
}

async function latestCapture(snapshot, canon, captureId) {
  const root = canon.capture_root?.replace(/\/$/, '');
  if (!root) fail('CAPTURE_NOT_ROUTED', `Canon ${canon.id} has no live-capture routing in the registry.`);
  const names = (await snapshot.tree()).filter((p) => p.startsWith(`${root}/CAP-`) && p.endsWith('.md') && !p.slice(root.length + 1).includes('/')).sort();
  const path = `${root}/${captureId}.md`;
  if (!names.includes(path)) fail('CAPTURE_MISSING', `${captureId} is not committed on the canonical branch. Capture the visible tail first.`);
  if (names.at(-1) !== path) fail('CAPTURE_NOT_LATEST', `A newer capture exists (${names.at(-1).split('/').pop().replace('.md', '')}). Checkpoint from the newest capture.`);
  const cap = parseCapture((await snapshot.read(path)).text, canon.id, canon.prefix, path);
  return { path, ...cap };
}

function checkNewState({ oldState, newState, id, capture }) {
  const protectedOf = (t) => t.split(/\r?\n/).filter((l) => PROTECTED.test(l));
  if (JSON.stringify(protectedOf(oldState)) !== JSON.stringify(protectedOf(newState))) {
    fail('PROTECTED_LINE_CHANGED', 'A checkpoint may not change the branch guard or the last complete sync line.');
  }
  const s = parseState(newState);
  if (s.checkpoint !== id) fail('CHECKPOINT_LINE_MISMATCH', `The state's **Current checkpoint:** must be \`${id}\` after the edits.`, { expected: id, found: s.checkpoint });
  const msg = /^(.+)#(\d+)$/.exec(s.saved_endpoint ?? '');
  if (!msg || msg[1] !== capture.id || Number(msg[2]) < 1 || Number(msg[2]) > capture.messages.length) {
    fail('ENDPOINT_MISMATCH', `The state's **Saved endpoint:** must be \`${capture.id}\` with a message number from 1 to ${capture.messages.length}.`, { expected_capture: capture.id, messages: capture.messages.length, found: s.saved_endpoint });
  }
  const block = sceneBlock(newState);
  if (block && (block.checkpoint !== id || block.endpoint !== s.saved_endpoint)) {
    fail('SCENE_BLOCK_STALE', 'The Scene IDs block must carry the new checkpoint and endpoint; include edits for its `checkpoint:` and `endpoint:` lines.', { block_checkpoint: block.checkpoint, block_endpoint: block.endpoint });
  }
  return { state: s, block };
}

export async function prepareCheckpoint(config, fetcher, args) {
  requireWrites(config);
  const entry = {
    title: plainLine(args.entry.title, 120, 'entry.title'),
    summary: plainLine(args.entry.summary, 2000, 'entry.summary'),
    changes: (args.entry.changes ?? []).map((c, i) => plainLine(c, 500, `entry.changes[${i}]`)),
    uncertainties: (args.entry.uncertainties ?? []).map((c, i) => plainLine(c, 500, `entry.uncertainties[${i}]`)),
    targets: args.entry.targets ?? [],
  };
  if (!entry.targets.every(safeTarget)) fail('ENTRY_INVALID', 'entry.targets must be safe repository paths.');
  const scene = plainLine(args.scene, 80, 'scene');

  const { snapshot, canon } = await openCanon(config, fetcher, { canon: args.canon });
  const base = canon.path;
  const statePath = `${base}/00_CURRENT_STATE.md`, ledgerPath = `${base}/11_LIVE_SESSION_LEDGER.md`, bundlePath = `${base}/registry/registry.json`;
  const [state, ledger] = await Promise.all([snapshot.read(statePath), snapshot.read(ledgerPath)]);
  const capture = await latestCapture(snapshot, canon, args.capture_id);

  const { id, number } = nextCheckpointId(canon.prefix, new Date(), state.text, ledger.text);
  const edited = applyEdits(state.text, args.state_edits);
  const hasBlock = sceneBlock(edited) !== null;
  const newState = hasBlock ? regenerateBlock(edited, await registryFiles(snapshot, canon)) : edited;
  const { block } = checkNewState({ oldState: state.text, newState, id, capture });
  const newLedger = `${ledger.text.trimEnd()}\n\n${renderEntry({ id, entry, captureId: capture.id })}`;
  let bundle = null;
  if (block) {
    const existing = await snapshot.optional(bundlePath);
    if (existing) bundle = { path: bundlePath, blob: existing.git_blob_sha, text: updatedBundle(existing.text, block) };
  }

  const plan = {
    repo: config.repo, branch: config.branch, canon: canon.id, checkpoint_id: id, number, scene, capture_id: capture.id, base_sha: snapshot.sha,
    state: { path: statePath, blob: state.git_blob_sha, edits: args.state_edits, sha256: await sha256(newState) },
    ledger: { path: ledgerPath, blob: ledger.git_blob_sha, entry, sha256: await sha256(newLedger) },
    bundle: bundle && { path: bundle.path, blob: bundle.blob, sha256: await sha256(bundle.text) },
  };
  return {
    status: 'PREPARED',
    canon: canon.id,
    checkpoint_id: id,
    write_base_sha: snapshot.sha,
    capture: { id: capture.id, messages: capture.messages.length },
    review: {
      state_edits: args.state_edits.map((e) => ({ before: e.find, after: e.replace })),
      ledger_append: renderEntry({ id, entry, captureId: capture.id }),
      generated: bundle ? [bundle.path] : [],
      files_changed: [statePath, ledgerPath, ...(bundle ? [bundle.path] : [])],
      scene_ids_block: block,
    },
    plan_token: await seal(config, 'checkpoint', plan),
    note: 'Nothing was written. Review every hunk against the conversation and the opened canon, correct unsupported claims, then pass the unchanged plan_token to save_checkpoint only if the owner asked to save.',
  };
}

export async function saveCheckpoint(config, fetcher, args) {
  requireWrites(config);
  const plan = await open(config, 'checkpoint', args.plan_token);
  const { snapshot, canon } = await openCanon(config, fetcher, { canon: plan.canon });
  if (canon.id !== plan.canon) fail('PLAN_INVALID', 'The plan names a different canon.');
  const [state, ledger] = await Promise.all([snapshot.read(plan.state.path), snapshot.read(plan.ledger.path)]);

  if (new RegExp(`^## ${plan.checkpoint_id} `, 'm').test(ledger.text)) {
    return { status: 'ALREADY_SAVED', canon: plan.canon, checkpoint_id: plan.checkpoint_id, grounding_sha: snapshot.sha, message: 'This checkpoint is already in the ledger on the canonical branch; nothing was written.' };
  }
  if (state.git_blob_sha !== plan.state.blob || ledger.git_blob_sha !== plan.ledger.blob) {
    fail('CHECKPOINT_CONFLICT', 'The state or ledger changed after the plan was prepared. Re-read them, reconcile, and prepare again with the same capture.');
  }
  const capture = await latestCapture(snapshot, canon, plan.capture_id);
  const edited = applyEdits(state.text, plan.state.edits);
  const newState = sceneBlock(edited) !== null ? regenerateBlock(edited, await registryFiles(snapshot, canon)) : edited;
  const newLedger = `${ledger.text.trimEnd()}\n\n${renderEntry({ id: plan.checkpoint_id, entry: plan.ledger.entry, captureId: capture.id })}`;
  const { block } = checkNewState({ oldState: state.text, newState, id: plan.checkpoint_id, capture });
  const files = [
    { path: plan.state.path, text: newState, expect: plan.state.sha256 },
    { path: plan.ledger.path, text: newLedger, expect: plan.ledger.sha256 },
  ];
  if (plan.bundle) {
    const existing = await snapshot.read(plan.bundle.path);
    if (existing.git_blob_sha !== plan.bundle.blob || !block) fail('CHECKPOINT_CONFLICT', 'The generated registry bundle changed after the plan was prepared; prepare again.');
    files.push({ path: plan.bundle.path, text: updatedBundle(existing.text, block), expect: plan.bundle.sha256 });
  }
  for (const f of files) if ((await sha256(f.text)) !== f.expect) fail('PLAN_INVALID', 'The plan no longer reproduces; prepare the checkpoint again.');

  const head = snapshot.sha;
  const headCommit = await snapshot.api(`git/commits/${head}`);
  const blobs = [];
  for (const f of files) blobs.push((await mutate(config, fetcher, 'git/blobs', 'POST', { content: toBase64(encode(f.text)), encoding: 'base64' })).sha);
  const tree = await mutate(config, fetcher, 'git/trees', 'POST', {
    base_tree: headCommit.tree.sha,
    tree: files.map((f, i) => ({ path: f.path, mode: '100644', type: 'blob', sha: blobs[i] })),
  });
  const title = `${canon.id} checkpoint CP${String(plan.number).padStart(3, '0')}: ${plan.scene}`.slice(0, 72);
  const message = `${title}\n\nIDs: ${plan.checkpoint_id}, ${plan.capture_id}\n\nChanges:\n${files.map((f) => `  M ${f.path}`).join('\n')}\n`;
  const commit = await mutate(config, fetcher, 'git/commits', 'POST', { message, tree: tree.sha, parents: [head] });
  try {
    await mutate(config, fetcher, `git/refs/heads/${config.branch}`, 'PATCH', { sha: commit.sha, force: false });
  } catch (e) {
    if (e.code === 'WRITE_CONFLICT') fail('CHECKPOINT_CONFLICT', 'The branch advanced before the commit could land. Nothing changed; prepare again.');
    throw e;
  }

  // Re-read everything at the new commit; success is only what was verified.
  const landed = new Snapshot(config, fetcher, commit.sha);
  for (const f of files) {
    const got = await landed.read(f.path);
    if (got.text !== f.text) fail('CHECKPOINT_UNVERIFIED', `${f.path} at ${commit.sha} does not match what was sent. Do not report success.`, { commit_sha: commit.sha });
  }
  return {
    status: 'SAVED', verified: true, canon: canon.id, checkpoint_id: plan.checkpoint_id, capture_id: plan.capture_id,
    commit_sha: commit.sha, parent_sha: head, files: files.map((f) => f.path),
  };
}
