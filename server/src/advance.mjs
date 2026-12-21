import { captureVisibleTail } from './capture.mjs';
import { StoryError } from './errors.mjs';

const DEFAULT_TURNS = 8;
const DEFAULT_KB = 20;
const encoder = new TextEncoder();

/** A complete standalone out-of-character note, slash command or reserved [[control]]: not an RP turn. */
export function isControl(text) {
  const t = text.trim();
  if (/^\(\([\s\S]*\)\)$/.test(t) && !t.slice(2, -2).includes('))')) return true; // exactly one ((...)) note
  return /^\/[A-Za-z][\w:-]*(?: [^\n]*)?$/.test(t) || /^\[\[[^\]\n]+\]\]$/.test(t);
}

/** Deterministic counts for the supplied unsaved tail: every non-control user turn once, all visible UTF-8 bytes. */
export function tailStats(tail, turns = DEFAULT_TURNS, kb = DEFAULT_KB) {
  const userTurns = tail.filter((m) => m.role === 'user' && !isControl(m.text)).length;
  const bytes = tail.reduce((n, m) => n + encoder.encode(m.text).length, 0);
  const reasons = [];
  if (userTurns >= turns) reasons.push('exchanges');
  if (bytes >= kb * 1000) reasons.push('size');
  return { user_turns: userTurns, bytes, exchange_threshold: turns, size_threshold_kb: kb, due: reasons.length > 0, due_by: reasons };
}

/**
 * Per-reply cadence gate. The server is stateless: the caller supplies the visible tail since this chat's last
 * verified save (plus its last two captured messages). Below threshold nothing is read or written.
 */
export async function advanceTranscript(config, fetcher, args) {
  const stats = tailStats(args.visible_tail, args.exchange_threshold ?? DEFAULT_TURNS, args.size_threshold_kb ?? DEFAULT_KB);
  const base = { transcript_stats: stats };
  if (!args.enabled) return { status: 'PAUSED', ...base, message: 'Automatic capture is paused in this chat; nothing was written. Explicit capture still works.' };
  if (!args.active_rp) return { status: 'INACTIVE', ...base, message: 'No persistent roleplay is active; nothing was written.' };
  const last = args.visible_tail.at(-1);
  if (last.role === 'user' && isControl(last.text)) return { status: 'CONTROL_ONLY', ...base, message: 'The latest message is a control or out-of-character note; it cannot trigger a write.' };
  if (!stats.due) return { status: 'WAITING', ...base };
  if (args.retry_blocked) return { status: 'RETRY_BLOCKED', ...base, message: 'A previous capture failed or is unverified; no write was attempted. Inspect it, or ask the owner for an explicit retry.' };
  if (!config.writesEnabled) return { status: 'WRITES_DISABLED', ...base, message: 'A capture is due but the server has writes off (STORYWEAVE_CHECKPOINT_WRITES). Nothing was written; the unsaved tail is still unsaved.' };
  let result;
  try {
    result = await captureVisibleTail(config, fetcher, { canon: args.canon, visible_tail: args.visible_tail, scene: args.scene, request_id: args.request_id, apply: true });
  } catch (e) {
    if (!(e instanceof StoryError)) throw e;
    // A passing GitHub outage (retryable) is tried again on the next due reply; anything else
    // blocks automatic retries until the cause changes or the owner asks.
    if (e.code === 'TAIL_TRUNCATED') {
      return { status: 'CAPTURE_FAILED', ...base, code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}), retryable: false, retry_blocked_next: false,
        guidance: 'Not saved: the tail you sent was shortened. Do not pass retry_blocked. On the next due reply send the unsaved messages complete and verbatim; if they are too many for one call, save them first with capture_visible_tail in consecutive parts.' };
    }
    const retry = e.retryable === true;
    return { status: 'CAPTURE_FAILED', ...base, code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}), retryable: retry, retry_blocked_next: !retry,
      guidance: retry
        ? 'Not saved: GitHub was briefly unavailable. Keep the unsaved tail; the next due reply tries again. Report the code once.'
        : 'Not saved. Keep the unsaved tail, report the code once, and pass retry_blocked: true on later checks until the cause changes or the owner asks for a retry.' };
  }
  if (result.status === 'ALREADY_CAPTURED') return { status: 'ALREADY_CAPTURED', ...base, capture_id: result.capture_id, capture_path: result.capture_path, message: result.message };
  if (result.status === 'NOOP') return { status: 'ALREADY_CAPTURED', ...base, overlap: result.overlap, message: 'Everything supplied was already captured. Start the next tail after the last two messages.' };
  return {
    status: 'CAPTURED', verified: result.verified === true, ...base,
    capture_id: result.capture_id, capture_path: result.capture_path, commit_sha: result.commit_sha, message_count: result.message_count,
    notification: `((Transcript saved: ${result.capture_id} · commit ${String(result.commit_sha).slice(0, 7)}.))`,
    next_tail: 'Keep the last two captured messages and every message after them as the next tail.',
  };
}
