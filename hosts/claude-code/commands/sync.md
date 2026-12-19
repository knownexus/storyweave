---
description: Merge the oldest open ledger entries into canon (review the plan, then commit)
argument-hint: "[how many entries, or a few words]"
---

Follow the `storyweave` skill's sync guide. The owner has asked for this sync.

1. Call `get_sync_status` and list the open entries, oldest first. ${ARGUMENTS:+The owner said: "$ARGUMENTS".} Take whole entries from the top.
2. For each entry, re-read its targets with `continuity_lookup`, draft exact edits that add only what the entry says, and decide MERGED or PARTIAL.
3. Call `prepare_sync`. Show the owner every before/after, the relabels and what stays open, in a few lines.
4. After the owner confirms, call `save_sync` with the unchanged `plan_token`. Report the sync ID and commit only for `SAVED` with `verified: true`; otherwise report the exact status or code and say nothing was saved.
