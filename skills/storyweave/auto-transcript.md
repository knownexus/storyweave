# Automatic transcript capture

Only if the owner has opted in (a standing instruction such as "turn on automatic transcript capture"). Without it, never call `advance_transcript`; capture stays manual (see [transcript capture](capture.md)). The opt-in covers transcript files only. It never authorizes a checkpoint, sync, retcon or canon change.

## Each persistent roleplay reply

Call `advance_transcript` once, before writing the reply, for the incoming user turn. Do not call it during setup, testing, a `/noncanon` sandbox or maintenance (`active_rp: false`), and do not call it again for the same turn.

- `visible_tail`: the exact visible user and assistant messages since this chat's last verified save, ending with the current user turn. Start with the last two messages that save contained, so the server can prove the boundary. Before any save, supply everything still visible. Never paraphrase, never include hidden text or an unpresented draft, never send only the current turn when earlier unsaved text exists.
- `enabled`: false while the owner has paused automatic capture. `active_rp`: true only during active persistent roleplay.
- `exchange_threshold` (default 8) and `size_threshold_kb` (default 20): pass the values currently in force. `retry_blocked: true` after a failed save (see below).

Counting is deterministic and in code: every user turn that is not a lone `((note))`, slash command or `[[control]]` counts once, including short actions. All visible bytes, assistant text and out-of-character included, count toward size.

## Results

| Status | What to do |
|---|---|
| `WAITING` | Nothing was read or written. Carry on and keep accumulating the same tail. |
| `PAUSED`, `INACTIVE`, `CONTROL_ONLY` | No write. Respect the pause. |
| `CAPTURED`, `verified: true` | Show the returned `notification` as one short out-of-character line, outside dialogue and narration. Start the next tail with the last two captured messages. |
| `ALREADY_CAPTURED` | Nothing new. Start the next tail after the last two messages. |
| `WRITES_DISABLED` | Due, but the server has writes off. Say so once; keep the tail. |
| `CAPTURE_FAILED` | Not saved. Report the `code` once. Keep the full unsaved tail and pass `retry_blocked: true` on every later check until the cause is fixed or the owner asks for a retry. For a transient failure, wait until new text meets the thresholds again. |
| `CAPTURE_FAILED` with code `TAIL_TRUNCATED` | Not saved because the tail you sent was shortened. Do not set `retry_blocked`; on the next due reply send the unsaved messages complete and verbatim, in consecutive `capture_visible_tail` parts if there are many. |
| `RETRY_BLOCKED` | A write was deliberately not attempted. Fresh counts are returned. |

Never claim a save unless the status is `CAPTURED` with `verified: true`. Never loop to turn a failure into a success.

## Limits

The server only sees what you send and cannot watch the chat. If you skip the call, nothing is counted or saved. Say so rather than implying a background hook. Controls like `/autotranscript off|on|every N|size Nkb|status|defaults` are conversation instructions you track in this chat: they change the arguments you pass, not any server setting.

A checkpoint request while a save is due: run one capture covering the visible tail first (see [checkpoint saving](checkpoint-save.md)) and reuse that capture; do not make a second automatic one.
