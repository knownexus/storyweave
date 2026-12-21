import { fail } from './errors.mjs';
import { request } from './github.mjs';
import { toBase64 } from './write.mjs';
import { writeFailure } from './github-failure.mjs';
import { openCanon } from './scene.mjs';
import { Snapshot, sha256 } from './snapshot.mjs';

const ROLE = /^### (USER|ASSISTANT)[ \t]*\r?$/gm;
const SCHEMA = 'storyweave-live-capture/v2';
const CAPTURE_ID = /^CAP-([A-Z0-9_]+)-(\d{8})-(\d{6})$/;
const RECENT_WINDOW = 64;
const FILES_MAX = 12; // newest captures read until RECENT_WINDOW messages are known (bounds GitHub reads)
const BATCH = 4;
const REQUEST_ID = /^[A-Za-z0-9._:-]{8,64}$/;
const MAX_MESSAGES = 200;
const encode = (s) => new TextEncoder().encode(s);
// Truncation guard: a tail whose assistant replies were cut to their first line (as an assistant
// retyping a long chat into a tool call tends to do) is refused rather than saved as "exact".
const TRUNCATION_MIN_REPLIES = 6;
const TRUNCATION_SINGLE_LINE_SHARE = 0.8;
const TRUNCATION_MEDIAN_CHARS = 200;

/** Split `### USER` / `### ASSISTANT` blocks exactly as control/tools/live_transcript_capture.py does. */
export function splitMessages(data) {
  const marks = [...data.matchAll(ROLE)];
  if (!marks.length) fail('CAPTURE_INVALID', 'Input contains no ### USER / ### ASSISTANT message blocks.');
  if (data.slice(0, marks[0].index).trim()) fail('CAPTURE_INVALID', 'Unexpected text precedes the first role heading.');
  return marks.map((m, i) => {
    let body = data.slice(m.index + m[0].length, marks[i + 1]?.index ?? data.length);
    body = body.replace(/^(?:\r\n\r\n|\n\n|\r\n|\n)/, '').replace(/[\r\n]+$/, '');
    return { role: m[1], body };
  });
}

export function renderMessages(messages) {
  return messages.map(({ role, body }) => `### ${role}\n\n${body}\n`).join('\n');
}

export async function fingerprint(role, body) {
  return sha256(`${role}\0${body}`);
}

export function longestProvenOverlap(recent, candidate) {
  for (let k = Math.min(recent.length, candidate.length); k > 0; k--) {
    if (recent.slice(-k).every((x, i) => x === candidate[i])) return k;
  }
  return 0;
}

/** Turn the tool's {role,text} list into canonical messages; reject text that would corrupt the format. */
export function messagesFromTail(tail) {
  return tail.map(({ role, text }, i) => {
    const body = text.replace(/[\r\n]+$/, '');
    ROLE.lastIndex = 0;
    if (ROLE.test(body)) fail('TAIL_INVALID', `Message ${i + 1} contains a line that looks like a role heading.`);
    ROLE.lastIndex = 0;
    if (!body.trim()) fail('TAIL_INVALID', `Message ${i + 1} is empty.`);
    return { role: role.toUpperCase(), body };
  });
}

/**
 * Shape of the assistant replies in a tail: how many, the share that are a single line, the median
 * length. Full roleplay replies are multi-paragraph; a tail where nearly all are one short line was
 * almost certainly shortened before it reached the server.
 */
export function replyShape(messages) {
  const replies = messages.filter((m) => m.role === 'ASSISTANT').map((m) => m.body.trim());
  if (!replies.length) return { replies: 0, single_line_share: 0, median_chars: 0 };
  const lengths = replies.map((b) => [...b].length).sort((a, b) => a - b);
  const mid = lengths.length >> 1;
  const median = lengths.length % 2 ? lengths[mid] : Math.round((lengths[mid - 1] + lengths[mid]) / 2);
  const single = replies.filter((b) => !/\n/.test(b)).length;
  return { replies: replies.length, single_line_share: Math.round((single / replies.length) * 100) / 100, median_chars: median };
}

/** Refuse a tail that looks truncated, unless the owner has confirmed the replies really were that short. */
export function checkNotTruncated(messages, ownerConfirmed = false) {
  const shape = replyShape(messages);
  if (ownerConfirmed || shape.replies < TRUNCATION_MIN_REPLIES) return shape;
  if (shape.single_line_share >= TRUNCATION_SINGLE_LINE_SHARE && shape.median_chars < TRUNCATION_MEDIAN_CHARS) {
    fail('TAIL_TRUNCATED',
      `Nothing was written: ${Math.round(shape.single_line_share * 100)}% of the ${shape.replies} assistant replies are a single line (median ${shape.median_chars} characters), ` +
      'which means they were shortened. Send every message complete and verbatim. If the chat is too long for one call, capture it in several ' +
      'consecutive calls (each starting with the last two messages already saved) instead of shortening anything. ' +
      'Only if the owner confirms the replies really were that short, pass owner_confirmed_short_replies: true.',
      { reply_shape: shape });
  }
  return shape;
}

/** Parse one committed capture (header + messages); throws CAPTURE_INVALID if it is not a valid v2 capture. */
export function parseCapture(text, canonId, prefix, path) {
  const first = text.search(/^### (USER|ASSISTANT)[ \t]*\r?$/m);
  if (first < 0) fail('CAPTURE_INVALID', `${path} contains no visible message blocks.`);
  const header = text.slice(0, first);
  const field = (name) => new RegExp(`^${name}:\\s*(\\S+)\\s*$`, 'm').exec(header)?.[1] ?? null;
  const id = field('capture_id');
  const m = CAPTURE_ID.exec(id ?? '');
  if (field('schema') !== SCHEMA && field('schema') !== 'storyweave-live-capture/v1') fail('CAPTURE_INVALID', `${path} has an unsupported capture schema.`);
  if (field('canon') !== canonId) fail('CAPTURE_INVALID', `${path} canon does not match ${canonId}.`);
  if (!m || m[1] !== prefix || path.split('/').pop() !== `${id}.md`) fail('CAPTURE_INVALID', `${path} has an invalid capture ID.`);
  return { id, path, sequence: Number(m[3]), request_id: field('request_id'), messages: splitMessages(text.slice(first)) };
}

export function captureId(prefix, date, sequence) {
  return `CAP-${prefix}-${date.toISOString().slice(0, 10).replaceAll('-', '')}-${String(sequence).padStart(6, '0')}`;
}

export function renderCapture({ canon, id, capturedAt, messages, requestId }) {
  return (
    '# Storyweave Live Transcript Capture\n\n' +
    `schema: ${SCHEMA}\ncanon: ${canon}\ncapture_id: ${id}\ncaptured_at: ${capturedAt}\n` +
    (requestId ? `request_id: ${requestId}\n` : '') +
    'source: exact-visible-chat-tail\n\n## Exact visible messages\n\n' +
    renderMessages(messages)
  );
}

/**
 * PUT contents: creates a new file on the canonical branch (GitHub answers 422 if the path exists).
 * Sent once. If the answer is lost, the branch is re-read: the file there with exactly these bytes
 * means it landed; absent means it did not (sent once more); other bytes mean another writer took it.
 */
export async function createFile(config, fetcher, path, text, message) {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await request(config, fetcher, `contents/${encoded}`, {
        method: 'PUT', token: config.writeToken, retry: false,
        body: { message, content: toBase64(encode(text)), branch: config.branch },
      });
    } catch {
      const landed = await findLanded(config, fetcher, encoded, path, text);
      if (landed) return landed;
      continue;
    }
    if (!r.ok) {
      const error = await writeFailure(config, r, { method: 'PUT', endpoint: `contents/${encoded}`, retryable5xx: true });
      // A plain 409/422 means another writer took this path; a protection rule is not that.
      if (error.code === 'WRITE_CONFLICT') return { exists: true };
      throw error;
    }
    const body = await r.json();
    return { exists: false, commit_sha: body.commit?.sha, blob_sha: body.content?.sha };
  }
  fail('GITHUB_UNAVAILABLE', 'GitHub did not answer the capture write twice; the capture is not on the branch. Try again shortly.', undefined, { retryable: true });
}

/** After a lost answer: null if the file is absent, {exists:true} if other bytes are there, else the landed commit. */
async function findLanded(config, fetcher, encoded, path, text) {
  const r = await request(config, fetcher, `contents/${encoded}?ref=${encodeURIComponent(config.branch)}`, { token: config.writeToken });
  if (r.status === 404) return null;
  if (!r.ok) fail('WRITE_OUTCOME_UNKNOWN', `The capture write's outcome is unknown and ${path} could not be re-read; check the branch before capturing again.`, { capture_path: path });
  const file = await r.json();
  const same = typeof file.content === 'string' && file.content.replace(/\s/g, '') === toBase64(encode(text));
  if (!same) return { exists: true };
  const log = await request(config, fetcher, `commits?path=${encoded}&sha=${encodeURIComponent(config.branch)}&per_page=1`, { token: config.writeToken });
  const commit = log.ok ? (await log.json())[0]?.sha : null;
  if (!commit) fail('WRITE_OUTCOME_UNKNOWN', `${path} is on the branch but its commit could not be found; check the branch before capturing again.`, { capture_path: path });
  return { exists: false, commit_sha: commit, blob_sha: file.sha };
}

/**
 * The newest captures, oldest first: read back in small batches until RECENT_WINDOW messages are
 * known or FILES_MAX files were read, so a run of short captures cannot hide an older overlap.
 */
async function recentCaptures(snapshot, names, canon) {
  const out = [];
  let messages = 0;
  for (let end = names.length; end > 0 && out.length < FILES_MAX && messages < RECENT_WINDOW; end -= BATCH) {
    const slice = names.slice(Math.max(0, end - BATCH, names.length - FILES_MAX), end);
    const files = await Promise.all(slice.map((p) => snapshot.read(p)));
    for (const f of files.reverse()) {
      const cap = parseCapture(f.text, canon.id, canon.prefix, f.path);
      out.push(cap);
      messages += cap.messages.length;
    }
  }
  return out.sort((a, b) => a.sequence - b.sequence);
}

function sceneWords(scene) {
  return String(scene ?? '').replace(/[^\p{L}\p{N} -]/gu, '').trim().split(/\s+/).slice(0, 5).join(' ');
}

export async function captureVisibleTail(config, fetcher, args) {
  const apply = args.apply === true;
  if (apply && !config.writesEnabled) fail('WRITES_DISABLED', 'Writes are off. Set STORYWEAVE_CHECKPOINT_WRITES=enabled on the server to allow captures.');
  const messages = messagesFromTail(args.visible_tail);
  const requestId = args.request_id ?? null;
  if (requestId !== null && !REQUEST_ID.test(String(requestId))) fail('ARGUMENT_INVALID', 'request_id must be 8-64 letters, digits, dots, colons, dashes or underscores.');
  const { snapshot, canon } = await openCanon(config, fetcher, { canon: args.canon });
  if (!canon.capture_root) fail('CAPTURE_NOT_ROUTED', `Canon ${canon.id} has no live-capture routing in the registry.`);
  const root = canon.capture_root.replace(/\/$/, '');

  // Newest captures first, enough of them to cover the overlap window.
  const names = (await snapshot.tree())
    .filter((p) => p.startsWith(`${root}/CAP-`) && p.endsWith('.md') && !p.slice(root.length + 1).includes('/'))
    .sort();
  const parsed = await recentCaptures(snapshot, names, canon);
  const repeat = requestId && parsed.find((c) => c.request_id === requestId);
  if (repeat) {
    return { status: 'ALREADY_CAPTURED', canon: canon.id, grounding_sha: snapshot.sha, capture_id: repeat.id, capture_path: repeat.path, request_id: requestId, message_count: 0,
      message: `This request was already saved as ${repeat.id}; nothing was written.` };
  }
  let recent = [];
  for (const cap of parsed) {
    const fps = await Promise.all(cap.messages.map((m) => fingerprint(m.role, m.body)));
    const overlap = longestProvenOverlap(recent, fps);
    recent = [...recent, ...fps.slice(overlap)].slice(-RECENT_WINDOW);
  }
  const fps = await Promise.all(messages.map((m) => fingerprint(m.role, m.body)));
  const overlap = longestProvenOverlap(recent, fps);
  const fresh = messages.slice(overlap);
  if (!fresh.length) return { status: 'NOOP', canon: canon.id, grounding_sha: snapshot.sha, overlap, message_count: 0, message: 'No new messages: the visible tail is already captured.' };
  checkNotTruncated(fresh, args.owner_confirmed_short_replies === true);

  const retired = await snapshot.optional(`${root.replace(/\/captures$/, '')}/retired.yaml`);
  const retiredThrough = Number(/^retired_through_sequence:\s*(\d+)\s*$/m.exec(retired?.text ?? '')?.[1] ?? 0);
  const manifest = canon.capture_manifest ? await snapshot.optional(canon.capture_manifest) : null;
  const manifestNext = Number(/^next_sequence:\s*(\d+)\s*$/m.exec(manifest?.text ?? '')?.[1] ?? 1);
  const listed = names.map((p) => Number(CAPTURE_ID.exec(p.split('/').pop().replace(/\.md$/, ''))?.[3] ?? 0));
  let sequence = Math.max(manifestNext - 1, retiredThrough, ...listed, 0) + 1;

  const capturedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const when = new Date(capturedAt);
  const plan = (seq) => {
    const id = captureId(canon.prefix, when, seq);
    return { id, path: `${root}/${id}.md`, text: renderCapture({ canon: canon.id, id, capturedAt, messages: fresh, requestId }) };
  };
  const first = plan(sequence);
  const summary = { canon: canon.id, grounding_sha: snapshot.sha, capture_id: first.id, capture_path: first.path, message_count: fresh.length, overlap, provenance: snapshot.provenance() };
  if (!apply) return { status: 'DRY_RUN', ...summary, message: 'Nothing was written. Call again with apply: true to commit this capture.' };

  const scene = sceneWords(args.scene);
  for (let attempt = 0; attempt < 3; attempt++, sequence++) {
    const p = plan(sequence);
    const title = `${canon.id} transcript: capture CAP ${String(sequence).padStart(6, '0')}${scene ? ' ' + scene : ''}`;
    const made = await createFile(config, fetcher, p.path, p.text, title);
    if (made.exists) continue; // another writer took this sequence number: take the next one
    const check = await new Snapshot(config, fetcher, made.commit_sha).read(p.path);
    if (check.text !== p.text) fail('CAPTURE_UNVERIFIED', 'The committed capture does not match what was sent; do not report success.', { capture_path: p.path, commit_sha: made.commit_sha });
    return { status: 'CAPTURED', ...summary, capture_id: p.id, capture_path: p.path, commit_sha: made.commit_sha, verified: true, sha256: check.sha256 };
  }
  fail('CAPTURE_CONFLICT', 'Three sequence numbers were taken by other writers; retry.');
}
