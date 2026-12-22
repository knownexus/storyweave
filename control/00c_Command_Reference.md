# Storyweave — Command Reference

**Purpose:** copy/paste-ready controls. Convenience only; `00b`, `branch_registry.yaml` and the canon's `07_Rules_and_System_Mechanics.md` rule on any conflict.

## 1. Start / reload

| Command | Effect |
|---|---|
| `[[start]]` | Read-only bootstrap: pin one head SHA, resolve `primary`, load state/ledger/rules at that SHA, resume from the durable endpoint. |
| `[[refresh]]` | Read-only: re-pin the head and reload; report conflicts with unsaved events. |
| `/reload` | Light refresh: re-read only changed `control/` files since `GROUNDING_SHA`. |

## 2. Canon selection

```text
/canon primary
/canon <id>
/canonstatus
/branch list
/branch create <ID> [from <SOURCE>]
/branch promote <ID>
```

Create forks from a verified durable endpoint into a new `canons/<ID>/` (see `00b` §13). Promote moves only `primary`.

## 3. Durable save

| Command | Effect |
|---|---|
| `/transcript` | Capture the visible tail as one immutable `CAP-*` file (`control/tools/live_transcript_capture.py`). |
| `[[checkpoint]]` | Capture, then rewrite state and append a PENDING ledger entry in one commit. |
| `[[sync]]` | Capture, then merge PENDING entries into long-term authority in one commit. |
| "index the transcripts" | Write the scene index of each package still marked `semantic_index: pending` (`save_scene_index`). |

### Scene registry and time

After any change to the active scene: edit the state's `Location`, `Present`, checkpoint and endpoint lines (and `registry/`), then

```text
python3 control/tools/scene_registry.py --write
python3 control/tools/scene_registry.py --check
python3 control/tools/calendar_tool.py --check      # state Time line uses config/calendar.yaml
```

## 4. Non-canon sandbox

`/noncanon` enters a sandbox that never touches persistent canon. `/endnoncanon` returns to the durable endpoint and discards it.

## 5. OOC / actions / retcons

```text
*I walk over to the window.*            character action / narration
((Keep this scene light.))              OOC instruction, never an in-story event
[[She did not hear that conversation.]] explicit retcon / canon replacement
```

The reserved controls `[[start]]`, `[[checkpoint]]`, `[[sync]]`, `[[refresh]]`, `[[chapter]]` and `[[mode …]]` must stand alone; `[[checkpoint this change]]` is a retcon, not the command.

## 5a. Story mode

| Command | Effect |
|---|---|
| `[[mode guided]]` | This session only: the owner directs and the assistant writes prose passages (no player character). Persist it with `mode: guided` in `story.yaml`; plot point and chapter tools need that. |
| `[[mode roleplay]]` | This session only: back to roleplay (the owner plays a character). |
| `[[chapter]]` | Guided mode: close the current chapter: assemble its accepted passages verbatim, then dry-run and, on the owner's word, commit it with `save_chapter`. |

## 6. Story-specific commands

Add any story-specific controls here (point-of-view switches, in-world messaging channels, and so on) with their rules, and mirror channel rules in `07a`.

## 7. Safety reminders

- Never write across canons. Never edit `CAP-*` files or package payloads.
- Never claim a write succeeded before re-reading the commit.
- Unknowns stay unknown.

## 12. Commit message convention

Every commit on the canonical ref is one logical operation. Title (≤ 72 characters):

```text
<SCOPE> <type> [ID]: <what happened>
```

- `SCOPE`: a canon ID, or `repo` for shared control/tooling or more than one canon.
- `type`: `checkpoint`, `sync`, `transcript`, `canon` (retcon or fact edit), `reference`, `rules` (control docs), `tooling` (scripts/CI), `migration`.
- `ID`: optional short operation ID such as `CP024` or `SYNC022`.

Body: an `IDs:` line with every checkpoint/sync/TX/CAP/GAP ID touched (omit when none), then `Changes:` with one `A`/`M`/`D` line per file.

```text
MAIN checkpoint CP024: the lighthouse repair

IDs: MN-CP-20260101-024

Changes:
  M canons/MAIN/00_CURRENT_STATE.md
  M canons/MAIN/11_LIVE_SESSION_LEDGER.md
```

`/transcript` uses `<CANON> transcript: capture CAP <NNNNNN> <scene>`; the import workflow commits `<CANON> transcript: package CAP <NNNNNN>[-<NNNNNN>]`.
