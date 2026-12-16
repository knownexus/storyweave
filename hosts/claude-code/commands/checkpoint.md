---
description: Save a checkpoint of the current scene (capture, review the plan, then commit)
argument-hint: "[a few words naming the scene]"
---

Follow the `storyweave` skill's checkpoint-saving guide. The owner has asked for this checkpoint.

1. Capture the visible chat with `capture_visible_tail` (`apply: true`) and keep the capture ID.
2. Read the current state with `get_scene_context`, draft the exact `state_edits` and the ledger `entry` from what the conversation established, and call `prepare_checkpoint`${ARGUMENTS:+ with `scene` set to "$ARGUMENTS"}.
3. Show the owner the returned review (each before/after and the ledger text) in a few lines. Correct anything unsupported, then call `save_checkpoint` with the unchanged `plan_token`.
4. Report the checkpoint ID and commit only for `SAVED` with `verified: true`. Otherwise report the exact status or code and say nothing was saved.
