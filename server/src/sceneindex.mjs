import { commitFiles } from './commit.mjs';
import { fail } from './errors.mjs';
import { openCanon } from './scene.mjs';
import { TX, loadPackage, packageIndex } from './transcripts.mjs';

export const SCENE_DIR = 'transcripts/scenes';
const SCHEMA = 'storyweave-scene-index/v1';
const INDEX_NOTE = 'semantic index pending (`[[sync]]`)';

const bad = (message, details) => fail('SCENE_INDEX_INVALID', message, details);
const pad = (n) => String(n).padStart(4, '0');

function line(value, what) {
  const s = String(value ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  if (!s) bad(`${what} must not be empty.`);
  return s;
}

/**
 * The scenes of one package as canonical records. They must cover messages 1..total in order with
 * no gap or overlap: that is what lets a package be marked done, so a partial read cannot pass.
 */
export function checkScenes(scenes, total) {
  let next = 1;
  const out = scenes.map((s, i) => {
    const what = `Scene ${i + 1}`;
    if (s.from !== next) bad(`${what} starts at message ${s.from}, but message ${next} comes next. Scenes must cover every message once, in order.`, { expected_from: next, total_messages: total });
    if (s.to < s.from) bad(`${what} ends before it starts.`);
    if (s.to > total) bad(`${what} ends at message ${s.to}, but the package has ${total}.`, { total_messages: total });
    next = s.to + 1;
    return {
      from: s.from, to: s.to, title: line(s.title, `${what} title`), when: line(s.when, `${what} when`), where: line(s.where, `${what} where`),
      who: s.who.map((w) => line(w, `${what} who`)), topics: s.topics.map((t) => line(t, `${what} topics`)), summary: line(s.summary, `${what} summary`),
    };
  });
  if (next !== total + 1) bad(`The scenes stop at message ${next - 1}, but the package has ${total}. Read and index the rest first.`, { expected_from: next, total_messages: total });
  return out;
}

/** The scene file. Each scene is one `## ` section, so the search index returns it whole. */
export function renderSceneIndex({ canon, id, total, scenes }) {
  return [
    `# Scene index — ${id}`, '',
    `schema: ${SCHEMA}`, `canon: ${canon}`, `transcript_id: ${id}`, `messages: ${total}`, `scenes: ${scenes.length}`, '',
    'A finding aid: summaries, not exact wording and not canon. Open the numbered messages with `read_transcript`.',
    ...scenes.flatMap((s) => [
      '', `## ${pad(s.from)}-${pad(s.to)} — ${s.title}`, '',
      `- **Package:** ${id}`, `- **When:** ${s.when}`, `- **Where:** ${s.where}`, `- **Who:** ${s.who.join(', ') || 'none'}`, `- **Topics:** ${s.topics.join(', ')}`,
      '', s.summary,
    ]),
  ].join('\n') + '\n';
}

/** packages.yaml with this package's `semantic_index: pending` set to done; unchanged when it already is. */
export function markDone(text, id) {
  const at = text.search(new RegExp(`^\\s+id:\\s*${id}\\s*$`, 'm'));
  if (at < 0) bad(`${id} is not listed in packages.yaml.`);
  const after = text.slice(at);
  const next = after.search(/^\s*-\s/m);
  const block = next < 0 ? after : after.slice(0, next);
  if (!/^\s+semantic_index:\s*(pending|done)\s*$/m.test(block)) bad(`${id} has no semantic_index line in packages.yaml.`);
  return text.slice(0, at) + block.replace(/^(\s+semantic_index:[ \t]*)pending[ \t]*$/m, '$1done') + after.slice(block.length);
}

/** The transcript index with this package's pending note replaced by a pointer to its scene file. */
export function noteDone(text, id) {
  return text.split('\n').map((l) => (l.includes(`\`${id}\``) ? l.replace(INDEX_NOTE, `scene index: \`${SCENE_DIR}/${id}.md\``) : l)).join('\n');
}

/** IDs still marked pending, in story (file) order. */
export async function pendingPackages(snapshot, base) {
  return (await packageIndex(snapshot, base)).filter((p) => p.semantic_index === 'pending').map((p) => p.id);
}

export async function saveSceneIndex(config, fetcher, args) {
  const apply = args.apply === true;
  if (apply && !config.writesEnabled) fail('WRITES_DISABLED', 'Writes are off. Set STORYWEAVE_CHECKPOINT_WRITES=enabled on the server to allow scene indexes.');
  if (!TX.test(args.id)) fail('TRANSCRIPT_ID_INVALID', 'id must be a transcript package (TX-…) ID.');
  const { snapshot, canon } = await openCanon(config, fetcher, { canon: args.canon });
  const { total } = await loadPackage(snapshot, canon, args.id);
  const scenes = checkScenes(args.scenes, total);
  const path = `${canon.path}/${SCENE_DIR}/${args.id}.md`;
  const text = renderSceneIndex({ canon: canon.id, id: args.id, total, scenes });
  const existing = await snapshot.optional(path);
  const packagesPath = `${canon.path}/transcripts/packages.yaml`;
  const indexPath = `${canon.path}/12_TRANSCRIPT_INDEX.md`;
  const [packages, index] = await Promise.all([snapshot.read(packagesPath), snapshot.optional(indexPath)]);
  const files = [
    { path, text, old: existing?.text },
    { path: packagesPath, text: markDone(packages.text, args.id), old: packages.text },
    ...(index ? [{ path: indexPath, text: noteDone(index.text, args.id), old: index.text }] : []),
  ].filter((f) => f.text !== f.old).map((f) => ({ path: f.path, text: f.text }));
  const waiting = (await pendingPackages(snapshot, canon.path)).filter((id) => id !== args.id);
  const summary = { canon: canon.id, id: args.id, grounding_sha: snapshot.sha, scene_path: path, scenes: scenes.length, total_messages: total, still_pending: { count: waiting.length, next: waiting[0] ?? null } };
  if (!files.length) return { status: 'ALREADY_INDEXED', ...summary, message: 'This exact scene index is already saved; nothing was written.' };
  if (existing && existing.text !== text && args.replace !== true) {
    fail('SCENE_INDEX_EXISTS', `${args.id} already has a different scene index. Pass replace: true only to correct it.`, { scene_path: path });
  }
  if (!apply) return { status: 'DRY_RUN', ...summary, files: files.map((f) => f.path), message: 'Nothing was written. Call again with apply: true to commit this scene index.' };
  const message = `${canon.id} transcript: scene index ${args.id}\n\nIDs: ${args.id}\n\nChanges:\n${files.map((f) => `  ${f.path === path && !existing ? 'A' : 'M'} ${f.path}`).join('\n')}\n`;
  const done = await commitFiles(config, fetcher, snapshot, files, message, { conflict: 'SCENE_INDEX_CONFLICT', unverified: 'SCENE_INDEX_UNVERIFIED' });
  return { status: 'INDEXED', verified: true, ...summary, commit_sha: done.commit_sha };
}
