---
description: Save the exact visible chat as an immutable transcript capture
argument-hint: "[a few words naming the scene]"
---

Follow the `storyweave` skill's transcript capture guide. The owner has asked for this save.

1. Build `visible_tail` from this conversation: every user and assistant turn, in order and verbatim, each reply complete. Never paraphrase, shorten a reply to its first line, or fill gaps. For a long chat, save consecutive parts of about 60 messages instead.
2. Call `capture_visible_tail` without `apply` first and read the plan (capture ID, new messages, overlap dropped).
3. Then call it again with `apply: true`${ARGUMENTS:+ and `scene` set to "$ARGUMENTS"}.
4. Report the capture ID, path and commit only if the result is `CAPTURED` with `verified: true`. For any other status or error report the exact `status` or `code` and say nothing was saved.
