# Checkpoint saving

A checkpoint records where the scene stands: it updates the canon's `00_CURRENT_STATE.md` (checkpoint ID, saved endpoint, location, time, who is present) and appends one **PENDING** entry to `11_LIVE_SESSION_LEDGER.md`. It does not promote anything into canon files; that is a [sync](sync.md), a separate step on the owner's request.

## When

Only when the owner explicitly asks ("checkpoint", "save the scene", `[[checkpoint]]`). Never as a side effect of capture, and never to finish a turn.

## Steps

1. **Capture first.** Call `capture_visible_tail` with `apply: true` and keep the returned capture ID. A checkpoint must cite the newest committed capture.
   To find the last saved message of a capture, use `read_transcript` with `last: 2` rather than search excerpts.
2. **Read the current state.** Use `get_scene_context` for the exact current lines you will replace.
3. **Draft the edits.** `state_edits` is a list of exact `find` / `replace` pairs, each `find` occurring exactly once in the state file. At minimum:
   - the `**Current checkpoint:**` line gets the new ID. The ID is the next number for today (`<PREFIX>-CP-<YYYYMMDD>-<NNN>`). If you guess wrong, the error returns the expected one.
   - the `**Saved endpoint:**` line names the capture and the last message number: `` `CAP-…` msg 0042 ``.
   - location, time and present line, if they changed.
   - if the state has a `Scene IDs` block, do not edit it: the server regenerates it (and the registry bundle) from the Location and Present lines using the names and aliases in `registry/locations.yaml` and `registry/characters.yaml`. A location or person that is not in the registry is refused with `SCENE_UNRESOLVED`. Use a registry name or alias when one fits. When the scene has moved somewhere new, or a new character is present, register them in the same checkpoint with `registry_additions` (`locations`: name, aliases, parent ID, kind; `characters`: name, aliases, sheet). Add only what the conversation established, give a location its containing `parent` where canon says it, and list each addition in the review you show the owner. Additions are append-only and are refused if a name or alias already belongs to another entry (`REGISTRY_NAME_TAKEN`: use that entry instead) or if the generated registry is out of date (`REGISTRY_STALE`).
   Never touch the `BRANCH GUARD` or `Last complete safe-canon sync` lines.
4. **Write the ledger entry.** `entry` has a one-line `title` and `summary`, optional `changes` and `uncertainties` (one plain line each), and `targets` (canon files the later sync should update). Record only what the visible conversation established. Put anything unsure under `uncertainties`; never invent facts.
5. **Call `prepare_checkpoint`.** It writes nothing. Read the returned `review`: every before/after, the ledger text and the files that would change. Fix unsupported claims and prepare again.
6. **Call `save_checkpoint`** with the unchanged `plan_token` when the owner asked for the checkpoint, including as part of a larger job they asked for ([multi-step jobs](SKILL.md#multi-step-jobs)). Do not wait for a second "go" unless the review has `uncertainties` or a claim you could not support. Do not show or paraphrase the token.

## Results

| Status | Meaning |
|---|---|
| `PREPARED` | Nothing written. Never describe it as saved. |
| `SAVED` with `verified: true` | One commit, every file re-read at the new commit. Report the checkpoint ID and commit. |
| `ALREADY_SAVED` | The same plan was already committed. Say so. |
| `SAVED` with `rebased_over_commits` | Saved. Other commits (usually a transcript import) landed first and touched none of the checkpoint's files, so it was committed on top of them. Report it like any save. |
| error `CHECKPOINT_CONFLICT`, `CHECKPOINT_UNVERIFIED`, `PLAN_*` | Not saved (or unverified). Report the code and any `details.changed_paths`; prepare again only if the owner still wants it. |

Never claim a save succeeded unless the result says `SAVED` and `verified: true`.
