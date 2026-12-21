# Sync: merging ledger entries into canon

A sync carries **PENDING** ledger entries into the long-term authority files (the numbered canon files and `character_sheets/`), then relabels those entries MERGED or PARTIAL. It follows §12 of the repository's operating manual. `prepare_sync` checks the plan and `save_sync` lands it as one verified commit.

## When

Only when the owner asks ("sync", "merge the ledger", `[[sync]]`{{SYNC_HINT}}). Never on your own, and never to finish a turn. If `get_scene_context` returns `backlog.attention: true`, mention it **once** per session in one line ("Canon is N entries behind; say sync when you want them merged"), then carry on.

## Steps

1. **Capture first** if the chat has unsaved story ([transcript capture](capture.md)). Checkpoint first if the scene moved since the last checkpoint ([checkpoint saving](checkpoint-save.md)).
2. **See what is waiting.** Call `get_sync_status`. `open_entries` is oldest first; a sync takes whole entries from the top of that list, in order.
3. **Open each entry's targets.** For every entry you take, re-read the files on its `Targets:` line (and any other file the fact belongs in) at the current head with `continuity_lookup`. Find the exact lines that state the old fact.
4. **Draft the edits.** For each fact, one `find`/`replace` in the right file, naming the entry IDs it carries out. Never broaden an entry past its own text: add only what the entry says. Update higher-authority files first, then mirrors. Mark directly contradicted lines as superseded instead of deleting history.
5. **Choose each entry's status.**
   - `MERGED`: every target holds the new fact, either because an edit changes it or because you re-read the file and it already does (list that path in `already_present`).
   - `PARTIAL` with `remaining`: some of the entry's own deltas cannot be placed yet (unclear, unsupported, or the owner wants to decide). Name exactly what remains.
   - Anything you are unsure of stays out of the edits. Uncertainty is never merged.
6. **Prepare.** Call `prepare_sync` with a short `title`, the `entries`, the `edits` and optional `state_edits` (scene or time only; the server sets the sync lines). Fix any refusal (table below) and prepare again.
7. **Show the owner the review** (in the final report, unless they asked to approve it first): each file's before/after, the relabels and what stays open. Correct anything unsupported.
8. **Save** with `save_sync` and the unchanged `plan_token` once the owner has asked for the sync. Their request to sync (alone or as part of a larger job) is the confirmation; ask again only when the review leaves something you could not support or the owner said they want to see it first.
9. **Report** the sync ID, commit and what stays open, only for `SAVED` with `verified: true`.

## Results

| Result | Meaning |
|---|---|
| `PREPARED` | Nothing written. Review, then save only on the owner's word. |
| `SAVED` with `verified: true` | Landed and re-read. `complete: false` means entries are still open (`still_open`). |
| `ALREADY_SAVED` | This plan was saved earlier; nothing new was written. |
| error `SYNC_ORDER` | Take whole open entries oldest first; `details.open` lists them. |
| error `SYNC_TARGET_INVALID` | Only numbered canon files (not 00 or 11) and `character_sheets/` of this canon can be edited by a sync. |
| error `SYNC_TARGET_UNMET` | A MERGED entry's target is not edited. Edit it, re-read it and list it in `already_present`, or make the entry PARTIAL. |
| error `EDIT_NOT_UNIQUE`, `SYNC_TARGET_MISSING`, `SYNC_TARGET_EXISTS` | Fix the edit against the file as it is now. |
| error `SYNC_CONFLICT` | A file changed after prepare (`details.changed_paths`). Nothing was written; re-read and prepare again. |
| error `SYNC_UNVERIFIED` | A commit landed but did not re-read as sent. Do not report success; tell the owner the commit. |

Rotation of the ledger is automatic in CI after a sync; never rotate by hand.
