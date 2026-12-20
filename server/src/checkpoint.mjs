import { rebasedNote } from './chapters.mjs';
import { commitFiles } from './commit.mjs';
import { fail } from './errors.mjs';
import { parseCapture } from './capture.mjs';
import { nameTable, norm, parseRegistryList, presentNames, resolveLocation } from './registry-yaml.mjs';
import { openCanon, parseState } from './scene.mjs';
import { sha256 } from './snapshot.mjs';
import { open, seal } from './write.mjs';
import { appendYaml, generatedWithAdditions, resolveAdditions } from './registry-additions.mjs';

const PROTECTED = /^\*\*(?:BRANCH GUARD|Last complete safe-canon sync):/;
const LABEL = '**Scene IDs**';
const LABEL_LINE = `${LABEL} (generated from \`registry/\` by \`control/tools/scene_registry.py --write\`; edit the registry and the state lines, not this block):`;
const BLOCK = /\*\*Scene IDs\*\*[^\n]*\n\n```yaml\n([\s\S]*?)```/;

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
    fail('SCENE_UNRESOLVED', `The state's Location ${JSON.stringify(info.location)} must resolve to exactly one registry location (found ${where.length ? where.join(', ') : 'none'}). Use a registry name or alias, or register the new place with registry_additions.locations.`);
  }
  const ids = new Set();
  for (const name of presentNames(info.present)) {
    const hit = charNames.get(norm(name));
    if (!hit || hit.size !== 1) fail('SCENE_UNRESOLVED', `Present name ${JSON.stringify(name)} must resolve to exactly one character in registry/characters.yaml. Use a registry name or alias, or register the new character with registry_additions.characters.`);
    for (const id of hit) ids.add(id);
  }
  const body = `scene:\n  checkpoint: ${info.checkpoint}\n  location_id: ${where[0]}\n  present: [${[...ids].sort().join(', ')}]\n  endpoint: ${info.saved_endpoint}\n`;
  const pattern = /\*\*Scene IDs\*\*[^\n]*\n\n```yaml\n[\s\S]*?```\n/;
  return stateText.replace(pattern, () => `${LABEL_LINE}\n\n\`\`\`yaml\n${body}\`\`\`\n`);
}

async function registryFiles(snapshot, canon) {
  const dir = `${canon.path}/registry`;
  const [loc, chr] = await Promise.all([snapshot.optional(`${dir}/locations.yaml`), snapshot.optional(`${dir}/characters.yaml`)]);
  return {
    locations: loc ? parseRegistryList(loc.text, 'locations', `${dir}/locations.yaml`) : [],
    characters: chr ? parseRegistryList(chr.text, 'characters', `${dir}/characters.yaml`) : [],
    raw: { locations: loc, characters: chr },
  };
}

/**
 * Resolve registry_additions (null when none) and the registry the Scene IDs block resolves against.
 * Deterministic for a given snapshot, request and checkpoint ID, so save reproduces prepare exactly.
 */
async function withAdditions(snapshot, canon, request, checkpointId) {
  const registry = await registryFiles(snapshot, canon);
  const tree = request ? new Set(await snapshot.tree()) : null;
  const additions = resolveAdditions(request, registry, {
    source: `Checkpoint ${checkpointId}`,
    sheetExists: (sheet) => tree.has(`${canon.path}/${sheet}`),
  });
  const merged = additions
    ? { locations: [...registry.locations, ...additions.locations], characters: [...registry.characters, ...additions.characters] }
    : registry;
  return { registry, additions, merged };
}

const REGISTRY_FILES = ['locations.yaml', 'characters.yaml', 'registry.json', 'LOCATION_LOOKUP.md'];

/** The blob of every registry input, so save can tell a registry edit after prepare from anything else. */
async function registryBase(snapshot, canon) {
  const files = await Promise.all(REGISTRY_FILES.map((n) => snapshot.optional(`${canon.path}/registry/${n}`)));
  return Object.fromEntries(REGISTRY_FILES.map((n, i) => [n, files[i]?.git_blob_sha ?? null]));
}

/** Every registry file the additions change: the YAML lists and the generated bundle and lookup. */
async function additionFiles(snapshot, canon, { registry, additions }, block) {
  const dir = `${canon.path}/registry`;
  const [bundle, lookup] = await Promise.all([snapshot.optional(`${dir}/registry.json`), snapshot.optional(`${dir}/LOCATION_LOOKUP.md`)]);
  const scene = block && { checkpoint: block.checkpoint, location_id: block.location_id, present: block.present, endpoint: block.endpoint };
  const generated = generatedWithAdditions({ registry, bundleText: bundle?.text ?? null, lookupText: lookup?.text ?? null, additions, scene });
  const out = [];
  for (const table of ['locations', 'characters']) {
    if (!additions[table].length) continue;
    const path = `${dir}/${table}.yaml`, file = registry.raw[table];
    out.push({ path, blob: file?.git_blob_sha ?? null, text: appendYaml(file?.text ?? null, table, additions[table], path) });
  }
  out.push({ path: `${dir}/registry.json`, blob: bundle.git_blob_sha, text: generated.bundle });
  if (generated.lookup !== null) out.push({ path: `${dir}/LOCATION_LOOKUP.md`, blob: lookup?.git_blob_sha ?? null, text: generated.lookup });
  return out;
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
  const reg = await withAdditions(snapshot, canon, args.registry_additions, id);
  const newState = hasBlock ? regenerateBlock(edited, reg.merged) : edited;
  const { block } = checkNewState({ oldState: state.text, newState, id, capture });
  const newLedger = `${ledger.text.trimEnd()}\n\n${renderEntry({ id, entry, captureId: capture.id })}`;
  let bundle = null, registryWrites = [];
  if (reg.additions) {
    registryWrites = await additionFiles(snapshot, canon, reg, block);
  } else if (block) {
    const existing = await snapshot.optional(bundlePath);
    if (existing) bundle = { path: bundlePath, blob: existing.git_blob_sha, text: updatedBundle(existing.text, block) };
  }

  const plan = {
    repo: config.repo, branch: config.branch, canon: canon.id, checkpoint_id: id, number, scene, capture_id: capture.id, base_sha: snapshot.sha,
    state: { path: statePath, blob: state.git_blob_sha, edits: args.state_edits, sha256: await sha256(newState) },
    ledger: { path: ledgerPath, blob: ledger.git_blob_sha, entry, sha256: await sha256(newLedger) },
    bundle: bundle && { path: bundle.path, blob: bundle.blob, sha256: await sha256(bundle.text) },
    ...(reg.additions ? {
      registry_additions: args.registry_additions,
      registry_base: await registryBase(snapshot, canon),
      registry: await Promise.all(registryWrites.map(async (f) => ({ path: f.path, blob: f.blob, sha256: await sha256(f.text) }))),
    } : {}),
  };
  const extra = registryWrites.map((f) => f.path);
  return {
    status: 'PREPARED',
    canon: canon.id,
    checkpoint_id: id,
    write_base_sha: snapshot.sha,
    capture: { id: capture.id, messages: capture.messages.length },
    review: {
      state_edits: args.state_edits.map((e) => ({ before: e.find, after: e.replace })),
      ledger_append: renderEntry({ id, entry, captureId: capture.id }),
      generated: bundle ? [bundle.path] : extra.filter((p) => !p.endsWith('.yaml')),
      files_changed: [statePath, ledgerPath, ...(bundle ? [bundle.path] : extra)],
      scene_ids_block: block,
      ...(reg.additions ? { registry_additions: reg.additions } : {}),
    },
    plan_token: await seal(config, 'checkpoint', plan),
    note: 'Nothing was written. Review every hunk against the conversation and the opened canon, correct unsupported claims (including any registry_additions), then pass the unchanged plan_token to save_checkpoint only if the owner asked to save.',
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
  if (plan.registry_base && JSON.stringify(await registryBase(snapshot, canon)) !== JSON.stringify(plan.registry_base)) {
    fail('CHECKPOINT_CONFLICT', 'The registry changed after the plan was prepared. Re-read it and prepare again with the same capture.');
  }
  const edited = applyEdits(state.text, plan.state.edits);
  const reg = await withAdditions(snapshot, canon, plan.registry_additions, plan.checkpoint_id);
  const newState = sceneBlock(edited) !== null ? regenerateBlock(edited, reg.merged) : edited;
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
  if (plan.registry) {
    const now = reg.additions ? await additionFiles(snapshot, canon, reg, block) : [];
    const same = now.length === plan.registry.length && now.every((f, i) => f.path === plan.registry[i].path && f.blob === plan.registry[i].blob);
    if (!same) fail('CHECKPOINT_CONFLICT', 'The registry changed after the plan was prepared; prepare again.');
    now.forEach((f, i) => files.push({ path: f.path, text: f.text, expect: plan.registry[i].sha256 }));
  }
  for (const f of files) if ((await sha256(f.text)) !== f.expect) fail('PLAN_INVALID', 'The plan no longer reproduces; prepare the checkpoint again.');

  const title = `${canon.id} checkpoint CP${String(plan.number).padStart(3, '0')}: ${plan.scene}`.slice(0, 72);
  const message = `${title}\n\nIDs: ${plan.checkpoint_id}, ${plan.capture_id}\n\nChanges:\n${files.map((f) => `  M ${f.path}`).join('\n')}\n`;
  // A newer capture or a registry edit landing first makes this plan stale; other commits
  // (transcript imports, index builds, unrelated canon files) are committed over.
  const watch = [`${canon.capture_root.replace(/\/$/, '')}/`, `${canon.path}/registry/locations.yaml`, `${canon.path}/registry/characters.yaml`];
  const done = await commitFiles(config, fetcher, snapshot, files, message, { conflict: 'CHECKPOINT_CONFLICT', unverified: 'CHECKPOINT_UNVERIFIED', watch });
  return {
    status: 'SAVED', verified: true, canon: canon.id, checkpoint_id: plan.checkpoint_id, capture_id: plan.capture_id,
    commit_sha: done.commit_sha, parent_sha: done.parent_sha, files: files.map((f) => f.path), ...rebasedNote(done),
  };
}
