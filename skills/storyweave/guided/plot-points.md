# Plot points

Plot points are the owner's intentions for what should happen later, kept in the canon's `13_PLOT_POINTS.md`. They are not a record of what has happened (that is the open-threads file and the chapters). Each point has an ID (`PP-001`), title, type, status, target chapter, the characters involved, a note and the chapter it was added in.

**Never invent a plot point the owner did not ask for.** You may suggest one in a single out-of-character line; it is saved only if the owner says so.

## Reading

`get_scene_context` gives `plot_points_due` every session. `list_plot_points` returns `current_chapter`, `points` (optionally filtered by `status` or `type`) and `due`. A point is due when it is still open (`OPEN` or `DUE`) and is either marked `DUE`, of type `immediate`, or targeted at or before `current_chapter` (the next unsaved chapter).

## Adding

When the owner says "remember this for later", "park this" or similar:

1. Choose the fields from what the owner said, asking only if it is unclear:

   | Type | Use for | Target |
   |---|---|---|
   | `immediate` | Should happen now or in the next scene or two | Usually null; it is due regardless |
   | `upcoming` | Belongs in a particular chapter | That chapter number |
   | `long-term` | An arc or payoff further off | null (unscheduled) or a distant chapter |

   `title` is a few words; `involves` lists character names; `note` holds what to address and any foreshadowing ideas, in the owner's terms.
2. Call `update_plot_points` with `ops: [{op: "add", title, type, target, involves, note}]` and `apply` omitted. The `DRY_RUN` result lists `changes` (the new ID) and the resulting `points`.
3. Show the owner the change in one or two lines. Call again with `apply: true` only after the owner agrees, or if they have a standing opt-in for saving plot points.

## Updating

`{op: "update", id, ...}` changes `status`, `type`, `target` or `note`; title and involves are fixed once added. Use it to retarget a point (`target`, or `null` to unschedule), mark it `DUE`, resolve it or drop it. Same dry-run, show, apply sequence.

- **Resolve** only when the owner agrees the story has addressed it. When saving a chapter, pass it in `save_chapter`'s `plot_points_resolved` instead, so it closes in the same commit.
- **Drop** only on the owner's word. Never let a point quietly lapse: if one has stayed due for a while, ask whether to keep, retarget or drop it.
- `RESOLVED` and `DROPPED` points are closed and cannot be changed (`PLOTPOINT_CLOSED`).

## Due points

At session start, tell the owner what is due before writing. During a round:

- **Weave it in** when the owner's direction leaves room and the point's note says how: a hint, a mention, foreshadowing, a small beat in keeping with the scene.
- **Offer it** in one out-of-character line after the passage when it would change the scene's direction, needs a scene change, or would resolve the point. Wait for the owner. This is the one line [guided turn](guided-turn.md#each-round) allows after the prose.

Never resolve a point, or make its central event happen, without the owner's direction.

**Unscheduled long-term points never become due on their own.** At each chapter close, after the save, offer in one line to review the plan with `list_plot_points` (for example `status: "OPEN"`), so long-term points come back: the owner may keep, target, mark `DUE` or drop them.

## Results

| Status | Meaning |
|---|---|
| `DRY_RUN` | Nothing written. Never describe it as saved. |
| `UPDATED` with `verified: true` | One commit, re-read. Report the IDs and the commit. |
| error `WRITES_DISABLED` | The server has writes off. Nothing was written. |
| error `PLOTPOINT_DUPLICATE`, `PLOTPOINT_UNKNOWN`, `PLOTPOINT_CLOSED`, `PLOTPOINTS_INVALID` | Not saved. Report the code; fix the op or ask the owner. |
| error `WRONG_MODE` | `story.yaml` is not `mode: guided`. |
| error `COMMIT_CONFLICT` | The branch moved after you read it. Nothing was written. Re-ground with `get_scene_context`, then dry-run again. |
| error `COMMIT_UNVERIFIED` | A commit landed (`details.commit_sha`) but did not re-read as sent. Never report it as saved; re-ground, check the files, and tell the owner. |
| error `CONFIG_INVALID` | `story.yaml` is invalid. Nothing was written. Report the message; the owner fixes `story.yaml`, then re-ground and dry-run again. |

Never claim a save succeeded unless the result says `UPDATED` and `verified: true`.
