import { applyEdits } from './checkpoint.mjs';
import { commitFiles } from './commit.mjs';
import { fail } from './errors.mjs';
import { openCanon, parseState } from './scene.mjs';
import { pendingPackages } from './sceneindex.mjs';
import { indexable, openIndex } from './searchindex.mjs';
import { sha256 } from './snapshot.mjs';
import { open, seal } from './write.mjs';

const OPEN = new Set(['PENDING', 'PARTIAL']);
const DEFAULTS = { pending: 5, captures: 10 };
const DAY = 86_400_000;
const CAP_SEQ = /^CAP-[A-Z0-9_]+-\d{8}-(\d{6})$/;
// Long-term authority a sync may edit: numbered canon files except the state (00) and the ledger (11), and character sheets.
const SYNC_TARGET = /^(?:(?!00_|11_)\d{2}[a-z]?_[A-Za-z0-9_.-]+\.md|character_sheets\/[A-Za-z0-9_.-]+\.md)$/;
const SERVER_LINES = /^\*\*(?:BRANCH GUARD|Latest sync attempt|Last complete safe-canon sync|Current checkpoint|Saved endpoint):/;

/**
 * Ledger entries in file order: every `## ID — title` heading followed by its `**Status:**` line.
 * `label` is the status's first word, the one rotation reads.
 */
export function parseLedger(text) {
  const heads = [...text.matchAll(/^## (\S+)(?: — (.*))?\r?\n\*\*Status:\*\*[ \t]*(.*?)\r?$/gm)];
  return heads.map((m, i) => {
    const end = heads[i + 1]?.index ?? text.length;
    const body = text.slice(m.index, end);
    const targets = /^\*\*Targets:\*\*\s*(.+?)\s*$/m.exec(body)?.[1] ?? '';
    const date = /-(\d{4})(\d{2})(\d{2})-\d{3}$/.exec(m[1]);
    return {
      id: m[1],
      title: (m[2] ?? '').trim(),
      status: m[3].trim(),
      label: (m[3].trim().split(/[\s—(:-]/)[0] || '').toUpperCase(),
      targets: /^none$/i.test(targets) ? [] : targets.split(',').map((t) => t.trim()).filter(Boolean),
      source: /^\*\*Source:\*\*\s*(\S+)/m.exec(body)?.[1] ?? null,
      date: date ? `${date[1]}-${date[2]}-${date[3]}` : null,
      statusLine: m[0].split(/\r?\n/)[1],
      start: m.index,
    };
  });
}

/** Entries still waiting for a sync, oldest first (ledger order). Sync records themselves never are. */
export const openEntries = (entries) => entries.filter((e) => OPEN.has(e.label) && !/-SYNC-/.test(e.id));

const ageDays = (date, now) => (date ? Math.max(0, Math.floor((now - Date.parse(`${date}T00:00:00Z`)) / DAY)) : null);

/** Captures committed after the one the state's saved endpoint names (null when the endpoint is not a capture). */
export function capturesAfter(tree, canon, endpoint) {
  const root = canon.capture_root?.replace(/\/$/, '');
  if (!root) return null;
  const seq = CAP_SEQ.exec(String(endpoint ?? '').split('#')[0])?.[1];
  const names = tree.filter((p) => p.startsWith(`${root}/CAP-`) && p.endsWith('.md') && !p.slice(root.length + 1).includes('/'))
    .map((p) => p.slice(root.length + 1, -3));
  if (seq === undefined) return { count: null, latest: names.sort().at(-1) ?? null };
  const after = names.filter((n) => Number(CAP_SEQ.exec(n)?.[1] ?? 0) > Number(seq)).sort();
  return { count: after.length, ids: after.slice(-10), latest: names.sort().at(-1) ?? null };
}

/** A compact backlog for get_scene_context: one tree read, no index read. */
export async function backlogSummary(snapshot, canon, stateText, ledgerText, now = Date.now()) {
  const waiting = openEntries(parseLedger(ledgerText));
  const caps = capturesAfter(await snapshot.tree(), canon, parseState(stateText).saved_endpoint);
  const oldest = waiting.length ? ageDays(waiting[0].date, now) : null;
  const reasons = attention(waiting.length, caps?.count ?? 0, DEFAULTS);
  return {
    open_entries: waiting.length,
    oldest_open_days: oldest,
    captures_after_endpoint: caps?.count ?? null,
    attention: reasons.length > 0,
    ...(reasons.length ? { note: `Canon is falling behind (${reasons.join('; ')}). Mention it once this session; get_sync_status has the details.` } : {}),
  };
}

function attention(pending, captures, limits) {
  const out = [];
  if (pending >= limits.pending) out.push(`${pending} ledger entries not yet synced`);
  if (captures >= limits.captures) out.push(`${captures} captures after the last checkpoint`);
  return out;
}

export async function syncStatus(config, fetcher, args) {
  const { snapshot, canon } = await openCanon(config, fetcher, args);
  const base = canon.path;
  const [state, ledger, unindexed] = await Promise.all([
    snapshot.read(`${base}/00_CURRENT_STATE.md`),
    snapshot.read(`${base}/11_LIVE_SESSION_LEDGER.md`),
    pendingPackages(snapshot, base),
  ]);
  const now = Date.now();
  const info = parseState(state.text);
  const waiting = openEntries(parseLedger(ledger.text));
  const tree = await snapshot.tree();
  const caps = capturesAfter(tree, canon, info.saved_endpoint);
  const limits = { pending: args.pending_threshold ?? DEFAULTS.pending, captures: args.capture_threshold ?? DEFAULTS.captures };
  const reasons = attention(waiting.length, caps?.count ?? 0, limits);
  return {
    status: 'OK',
    canon: canon.id,
    grounding_sha: snapshot.sha,
    current_checkpoint: info.checkpoint,
    last_complete_sync: info.last_sync,
    saved_endpoint: info.saved_endpoint,
    open_entries: waiting.map((e) => ({ id: e.id, title: e.title, label: e.label, age_days: ageDays(e.date, now), targets: e.targets, source: e.source })),
    captures_after_endpoint: caps,
    packages_awaiting_semantic_index: unindexed.length,
    ...(unindexed.length ? { next_packages_to_index: unindexed.slice(0, 10), scene_index_note: 'These packages have no scene index yet. Nothing is blocked: their full text is searchable. Write one with save_scene_index when the owner asks.' } : {}),
    search_index: await indexFreshness(config, snapshot, canon, tree),
    attention: reasons.length > 0,
    reasons,
    next_step: waiting.length
      ? 'Only on the owner\'s request: prepare_sync with the oldest open entries (whole entries, oldest first).'
      : (caps?.count ? 'Nothing to sync; newer captures can be checkpointed when the owner asks.' : 'Nothing waiting.'),
  };
}

async function indexFreshness(config, snapshot, canon, tree) {
  let index;
  try {
    index = await openIndex((p) => snapshot.api(p), canon.id, await sha256(`${config.repo}\0${config.token}`));
  } catch (e) {
    if (!e.retryable && e.code !== 'GITHUB_INVALID_RESPONSE') throw e;
    return { status: 'unavailable', code: e.code };
  }
  if (!index) return { status: 'absent' };
  const prefix = `${canon.path}/`;
  const indexed = new Map(index.manifest.files.map((f) => [f[0], f[1]]));
  const changed = tree.filter((p) => p.startsWith(prefix) && indexable(p.slice(prefix.length)) && indexed.get(p) !== snapshot.blobShas.get(p)).length;
  return { status: changed ? 'partial' : 'fresh', built_from: index.manifest.source_commit, changed_since_index: changed };
}

// ---------------------------------------------------------------------------------------------
// prepare_sync / save_sync

const plainLine = (text, max, what) => {
  if (typeof text !== 'string' || !text.trim() || text.length > max || /[\r\n\0]/.test(text)) fail('SYNC_INVALID', `${what} must be one plain line of at most ${max} characters.`);
  return text.trim();
};

function nextSyncId(prefix, date, ...texts) {
  const re = new RegExp(`${prefix}-SYNC-\\d{8}-(\\d{3})(?!\\d)`, 'g');
  const next = Math.max(0, ...texts.flatMap((t) => [...t.matchAll(re)].map((m) => Number(m[1])))) + 1;
  if (next > 999) fail('SYNC_ID_EXHAUSTED', 'Sync numbers above 999 are not supported.');
  return { id: `${prefix}-SYNC-${date}-${String(next).padStart(3, '0')}`, number: next };
}

/** A canon-relative path for a ledger target or an edit path; null when it points outside the canon. */
function relative(canon, path) {
  const p = String(path).trim().replace(/^\.\//, '');
  if (p.startsWith(`${canon.path}/`)) return p.slice(canon.path.length + 1);
  return p.startsWith('canons/') ? null : p;
}

/**
 * Everything a sync writes, computed from the snapshot alone, so prepare and save produce the same
 * bytes. `input` is the validated request; `syncId`/`number` are fixed at prepare.
 */
async function buildSync(snapshot, canon, input, { syncId }) {
  const base = canon.path;
  const statePath = `${base}/00_CURRENT_STATE.md`, ledgerPath = `${base}/11_LIVE_SESSION_LEDGER.md`;
  const [state, ledger] = await Promise.all([snapshot.read(statePath), snapshot.read(ledgerPath)]);
  const waiting = openEntries(parseLedger(ledger.text));

  // Whole entries, oldest first: the selection must be the first N open entries, in order.
  const chosen = input.entries.map((e) => e.id);
  const expected = waiting.slice(0, chosen.length).map((e) => e.id);
  if (!chosen.length || JSON.stringify(chosen) !== JSON.stringify(expected)) {
    fail('SYNC_ORDER', `Sync whole open entries oldest first: the next ${chosen.length || 1} are ${waiting.slice(0, Math.max(1, chosen.length)).map((e) => e.id).join(', ') || 'none'}.`, { open: waiting.map((e) => e.id).slice(0, 20) });
  }
  const byId = new Map(waiting.map((e) => [e.id, e]));

  // Target edits, grouped per file in the order given.
  const groups = new Map();
  input.edits.forEach((e, i) => {
    const rel = relative(canon, e.path);
    if (!rel || !SYNC_TARGET.test(rel)) fail('SYNC_TARGET_INVALID', `Edit ${i + 1}: ${e.path} is not a long-term authority file of ${canon.id} (numbered canon files other than 00/11, or character_sheets/).`);
    if (!e.entries.length || e.entries.some((id) => !chosen.includes(id))) fail('SYNC_INVALID', `Edit ${i + 1} must name the synced entries it carries out.`);
    const path = `${base}/${rel}`;
    if (!groups.has(path)) groups.set(path, { create: false, edits: [], entries: new Set() });
    const g = groups.get(path);
    if (e.create) {
      if (g.edits.length || g.create) fail('SYNC_INVALID', `Edit ${i + 1}: a new file must be created by one edit only.`);
      g.create = true;
    }
    g.edits.push(e);
    e.entries.forEach((id) => g.entries.add(id));
  });
  const files = [];
  for (const [path, g] of groups) {
    const existing = await snapshot.optional(path);
    if (g.create && existing) fail('SYNC_TARGET_EXISTS', `${path} already exists; edit it instead of creating it.`);
    if (!g.create && !existing) fail('SYNC_TARGET_MISSING', `${path} does not exist; pass create: true to add it.`);
    let text;
    try {
      text = g.create ? g.edits[0].replace : applyEdits(existing.text, g.edits);
    } catch (e) {
      if (e.code === 'EDIT_NOT_UNIQUE') fail('EDIT_NOT_UNIQUE', `${path}: ${e.message}`, e.details);
      throw e;
    }
    if (!g.create && text === existing.text) fail('SYNC_INVALID', `${path}: the edits change nothing.`);
    files.push({ path, text, blob: existing?.git_blob_sha ?? null, entries: [...g.entries], hunks: g.edits.map((e) => ({ before: e.create ? null : e.find, after: e.replace })) });
  }

  // MERGED means every target on the entry's Targets line holds the new fact: edited here, or confirmed present.
  for (const sel of input.entries) {
    const entry = byId.get(sel.id);
    if (sel.status === 'PARTIAL') continue;
    for (const t of entry.targets) {
      const rel = relative(canon, t);
      if (rel === null) continue; // another canon's file: outside this sync
      const path = `${base}/${rel}`;
      const edited = groups.get(path)?.entries.has(sel.id);
      const confirmed = (sel.already_present ?? []).map((p) => `${base}/${relative(canon, p)}`).includes(path);
      if (!edited && !confirmed) {
        fail('SYNC_TARGET_UNMET', `${sel.id} targets ${rel}, but no edit for it changes that file. Edit it, list it in already_present after re-reading it, or mark the entry PARTIAL with what remains.`, { entry: sel.id, target: rel });
      }
      if (confirmed && !edited && !(await snapshot.optional(path))) fail('SYNC_TARGET_MISSING', `${sel.id}: ${rel} is listed as already_present but does not exist.`);
    }
  }

  // Ledger: relabel the synced entries, then append this sync's record.
  const merged = input.entries.filter((e) => e.status === 'MERGED').map((e) => e.id);
  const partial = input.entries.filter((e) => e.status === 'PARTIAL');
  const stillOpen = [...partial.map((e) => e.id), ...waiting.slice(chosen.length).map((e) => e.id)];
  const complete = stillOpen.length === 0;
  let newLedger = ledger.text;
  for (const sel of [...input.entries].reverse()) { // from the end, so earlier offsets stay valid
    const entry = byId.get(sel.id);
    const lineStart = newLedger.indexOf('\n', entry.start) + 1;
    const lineEnd = newLedger.indexOf('\n', lineStart);
    const label = sel.status === 'MERGED' ? `**Status:** MERGED (${syncId})` : `**Status:** PARTIAL (${syncId}) — remaining: ${sel.remaining}`;
    newLedger = newLedger.slice(0, lineStart) + label + (lineEnd < 0 ? '' : newLedger.slice(lineEnd));
  }
  const lines = [
    `## ${syncId} — ${input.title}`,
    `**Status:** ${complete ? 'COMPLETE' : `INCOMPLETE — ${stillOpen.length} entr${stillOpen.length === 1 ? 'y' : 'ies'} still open`}`,
    '',
    `- Merged: ${merged.join(', ') || 'none'}`,
    ...partial.map((e) => `- Partly merged: ${e.id} — remaining: ${e.remaining}`),
    ...(stillOpen.length ? [`- Still open: ${stillOpen.join(', ')}`] : []),
    '',
    `**Files:** ${files.map((f) => f.path.slice(base.length + 1)).join(', ') || 'none'}`,
  ];
  newLedger = `${newLedger.trimEnd()}\n\n${lines.join('\n')}\n`;

  // State: the owner's optional edits, then the server-owned sync lines.
  let newState = input.state_edits.length ? applyEdits(state.text, input.state_edits) : state.text;
  const serverLines = (t) => t.split(/\r?\n/).filter((l) => SERVER_LINES.test(l));
  if (JSON.stringify(serverLines(newState)) !== JSON.stringify(serverLines(state.text))) {
    fail('PROTECTED_LINE_CHANGED', 'state_edits may not change the branch guard, checkpoint, saved endpoint or sync lines; the server sets the sync lines.');
  }
  newState = newState.replace(/^\*\*Latest sync attempt:\*\*.*$/m, () => `**Latest sync attempt:** \`${syncId}\``);
  if (complete) newState = newState.replace(/^\*\*Last complete safe-canon sync:\*\*.*$/m, () => `**Last complete safe-canon sync:** \`${syncId}\``);

  const out = [...files.map(({ path, text, blob }) => ({ path, text, blob }))];
  if (newState !== state.text) out.push({ path: statePath, text: newState, blob: state.git_blob_sha });
  out.push({ path: ledgerPath, text: newLedger, blob: ledger.git_blob_sha });
  return {
    files: out,
    review: {
      targets: files.map((f) => ({ path: f.path, entries: f.entries, ...(f.blob ? { hunks: f.hunks } : { create: f.text }) })),
      ledger_relabels: input.entries.map((e) => ({ id: e.id, to: e.status, ...(e.remaining ? { remaining: e.remaining } : {}) })),
      ledger_append: lines.join('\n'),
      state_changed: newState !== state.text,
      still_open: stillOpen,
      complete,
    },
    merged,
  };
}

function validInput(args) {
  const entries = (args.entries ?? []).map((e, i) => {
    if (e.status !== 'MERGED' && e.status !== 'PARTIAL') fail('SYNC_INVALID', `entries[${i}].status must be MERGED or PARTIAL.`);
    return {
      id: String(e.id),
      status: e.status,
      ...(e.status === 'PARTIAL' ? { remaining: plainLine(e.remaining, 500, `entries[${i}].remaining`) } : {}),
      ...(e.already_present?.length ? { already_present: e.already_present.map(String) } : {}),
    };
  });
  if (new Set(entries.map((e) => e.id)).size !== entries.length) fail('SYNC_INVALID', 'Each entry may appear once.');
  return {
    title: plainLine(args.title, 120, 'title'),
    entries,
    edits: (args.edits ?? []).map((e) => ({ path: String(e.path), find: e.find ?? '', replace: e.replace ?? '', entries: (e.entries ?? []).map(String), create: e.create === true })),
    state_edits: args.state_edits ?? [],
  };
}

function requireWrites(config) {
  if (!config.writesEnabled) fail('WRITES_DISABLED', 'Writes are off. Set STORYWEAVE_CHECKPOINT_WRITES=enabled on the server to allow syncs.');
}

export async function prepareSync(config, fetcher, args) {
  requireWrites(config);
  const input = validInput(args);
  const { snapshot, canon } = await openCanon(config, fetcher, { canon: args.canon });
  const [state, ledger] = await Promise.all([snapshot.read(`${canon.path}/00_CURRENT_STATE.md`), snapshot.read(`${canon.path}/11_LIVE_SESSION_LEDGER.md`)]);
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const { id, number } = nextSyncId(canon.prefix, date, state.text, ledger.text);
  const built = await buildSync(snapshot, canon, input, { syncId: id });
  const plan = {
    repo: config.repo, branch: config.branch, canon: canon.id, sync_id: id, number, base_sha: snapshot.sha, input,
    files: await Promise.all(built.files.map(async (f) => ({ path: f.path, blob: f.blob, sha256: await sha256(f.text) }))),
  };
  return {
    status: 'PREPARED',
    canon: canon.id,
    sync_id: id,
    write_base_sha: snapshot.sha,
    review: { ...built.review, files_changed: built.files.map((f) => f.path) },
    plan_token: await seal(config, 'sync', plan),
    note: 'Nothing was written. Check every hunk against its ledger entry and the opened canon (never broaden an entry past its source), then pass the unchanged plan_token to save_sync only if the owner asked to sync.',
  };
}

export async function saveSync(config, fetcher, args) {
  requireWrites(config);
  const plan = await open(config, 'sync', args.plan_token);
  const { snapshot, canon } = await openCanon(config, fetcher, { canon: plan.canon });
  if (canon.id !== plan.canon) fail('PLAN_INVALID', 'The plan names a different canon.');
  const ledger = await snapshot.read(`${canon.path}/11_LIVE_SESSION_LEDGER.md`);
  if (new RegExp(`^## ${plan.sync_id} `, 'm').test(ledger.text)) {
    return { status: 'ALREADY_SAVED', canon: plan.canon, sync_id: plan.sync_id, grounding_sha: snapshot.sha, message: 'This sync is already in the ledger on the canonical branch; nothing was written.' };
  }
  for (const f of plan.files) {
    const now = await snapshot.optional(f.path);
    if ((now?.git_blob_sha ?? null) !== f.blob) fail('SYNC_CONFLICT', `${f.path} changed after the sync was prepared. Re-read it and prepare again.`, { changed_paths: [f.path] });
  }
  const built = await buildSync(snapshot, canon, plan.input, { syncId: plan.sync_id });
  const expect = new Map(plan.files.map((f) => [f.path, f.sha256]));
  if (built.files.length !== plan.files.length) fail('PLAN_INVALID', 'The plan no longer reproduces; prepare the sync again.');
  for (const f of built.files) if (expect.get(f.path) !== (await sha256(f.text))) fail('PLAN_INVALID', 'The plan no longer reproduces; prepare the sync again.');

  const cps = built.merged.concat(plan.input.entries.filter((e) => e.status === 'PARTIAL').map((e) => e.id))
    .map((id) => /-CP-\d{8}-(\d{3})$/.exec(id)?.[1]).filter(Boolean).map((n) => `CP${n}`);
  const title = `${canon.id} sync SYNC${String(plan.number).padStart(3, '0')}: ${cps.length ? `[${cps.join(', ')}] ` : ''}${plan.input.title}`.slice(0, 72);
  const message = `${title}\n\nIDs: ${[plan.sync_id, ...plan.input.entries.map((e) => e.id)].join(', ')}\n\nChanges:\n${built.files.map((f) => `  ${f.blob ? 'M' : 'A'} ${f.path}`).join('\n')}\n`;
  const done = await commitFiles(config, fetcher, snapshot, built.files, message, { conflict: 'SYNC_CONFLICT', unverified: 'SYNC_UNVERIFIED' });
  return {
    status: 'SAVED', verified: true, canon: canon.id, sync_id: plan.sync_id, commit_sha: done.commit_sha, parent_sha: done.parent_sha,
    merged: built.merged, still_open: built.review.still_open, complete: built.review.complete, files: built.files.map((f) => f.path),
    ...(done.rebased ? { rebased_over_commits: done.rebased, base_sha: done.base_sha } : {}),
  };
}
