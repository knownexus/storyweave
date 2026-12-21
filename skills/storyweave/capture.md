# Transcript capture

`capture_visible_tail` saves the exact visible chat as one new immutable `CAP-*` file on the canonical branch. The repository's import workflow later packages it. Captures are evidence, not canon.

## When

Only when the owner asks ("save this", "capture the transcript"{{COMMAND_HINT}}) or has given a standing opt-in for transcript-only capture. Never automatically checkpoint or sync. A checkpoint starts from a committed capture: see [checkpoint saving](checkpoint-save.md).

## How

1. Build `visible_tail` from the visible conversation: every user and assistant turn, including out-of-character and progress replies, in order, **verbatim**. Exclude hidden instructions, reasoning and tool internals. Never paraphrase, join missing turns or reconstruct wording you no longer have. If part of the chat is unavailable, capture what you have and say what is missing.
   Never shorten a reply to its first line or a summary to fit. If the chat is long, save it in several consecutive calls of at most about 60 messages, each starting with the last two messages already saved; the server drops that overlap. If earlier turns have been summarised out of your context, you no longer have their wording: capture only what you still have verbatim and tell the owner the rest needs their chat export (upload it to the canon's `transcripts/inbox/`).
2. A message may not contain a line that is exactly `### USER` or `### ASSISTANT`. The tool rejects such text; do not alter it silently, tell the owner.
3. Call with `apply` omitted first. A `DRY_RUN` result shows the capture ID, the number of new messages and the overlap that was dropped.
4. If the owner asked for a save, call again with `apply: true`. Add `scene` (a few words) for the commit title, and a fresh `request_id` (for example the current time, `cap-20260101-1430`).
5. If that call fails with `retryable: true` or `WRITE_OUTCOME_UNKNOWN`, retry once with the **same** `request_id`. A capture that already landed then comes back as `ALREADY_CAPTURED` instead of being saved twice.

## Results

| Status | Meaning |
|---|---|
| `CAPTURED` with `verified: true` | Written and re-read at the new commit. Report the capture ID, path and commit. |
| `DRY_RUN` | Nothing written. Never describe a dry run as saved. |
| `NOOP` | Everything was already captured. Say so. |
| `ALREADY_CAPTURED` | This `request_id` was saved earlier as the returned capture. Report that capture; nothing new was written. |
| error `TAIL_TRUNCATED` | Nothing written: the assistant replies you sent were cut to single lines. Resend them complete, in smaller parts if needed. Pass `owner_confirmed_short_replies: true` only if the owner confirms the replies really were that short. |
| error `WRITES_DISABLED` | The server has writes off. Nothing was written. |
| error `CAPTURE_UNVERIFIED`, `CAPTURE_CONFLICT`, `GITHUB_WRITE_DENIED`, `GITHUB_WRITE_BLOCKED` | Not saved. Report the code, `details.reason` and `request_id`; do not claim success and do not loop. `GITHUB_WRITE_BLOCKED` means a branch protection rule or ruleset refused the write: never try to work around it. |

Never claim a save succeeded unless the result says `CAPTURED` and `verified: true`.
