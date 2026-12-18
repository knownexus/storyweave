# Chapters

A chapter is the saved unit of a guided story: the accepted passages, assembled verbatim, committed as one file under the canon's `guided.chapter_dir` (`NN_<slug>.md`) with front matter and a SAVED ledger entry. Saved chapters are immutable; a revision is a new file.

## Closing a chapter

When the owner says `[[chapter]]`, "next chapter" or similar:

1. **Propose** a chapter title and a one-line summary from what the chapter contains. The owner may change either.
2. **Assemble the text.** Take the accepted passages of this chapter in order, verbatim: where the owner had a passage rewritten, use the version they kept. Leave out direction, `((notes))` and out-of-character lines. Never paraphrase, smooth joins or reconstruct a passage you no longer have; if part of the chapter is not visible, say what is missing and ask.
3. **Check the text.** A line that is only `---` or starts with `## ` is refused. Do not change it silently: tell the owner and propose a scene break `* * *` or a `###` heading instead.
4. **Ask about plot points.** Which points did the chapter move forward (`plot_points_advanced`) and which did it settle (`plot_points_resolved`)? Suggest from `plot_points_due`; the owner decides.
5. **Dry run.** Call `save_chapter` with `title`, `text`, the plot point lists and `apply` omitted (`number` omitted means the next unsaved chapter; `pov` omitted means `guided.pov`). The `DRY_RUN` result shows `chapter`, `path`, `files` and `ledger_append`. Show the owner the path and plot point changes.
6. **Save** with the same arguments and `apply: true` only when the owner asks to save, or has a standing opt-in for saving chapters.
7. **Offer a capture and checkpoint** after a saved chapter, together in one line. A checkpoint is a separate step: `prepare_checkpoint` needs the `capture_id` of a committed `capture_visible_tail`, and guided mode does not capture on its own. Do both only if the owner asks, following [capture](../capture.md) and then [checkpoint saving](../checkpoint-save.md). The one-line summary can serve as the ledger entry's summary.
8. **Offer a plot point review** in the same line: a `list_plot_points` look at open points, so unscheduled long-term points (never in `plot_points_due`) come back. See [plot points](plot-points.md#due-points).

Then wait. Begin the next chapter only when the owner directs its first passage.

## Revising a saved chapter

Call `save_chapter` with `number` set to the saved chapter, `revise: true` and the full revised `text`, dry run first. It writes `NN_<slug>.rK.md`, with a ledger heading ending ` (rK)`, and leaves earlier versions untouched. Do not list points in `plot_points_resolved` that the original save already resolved.

## Results

| Status | Meaning |
|---|---|
| `DRY_RUN` | Nothing written. Never describe it as saved. |
| `SAVED` with `verified: true` | One commit: chapter, ledger and resolved plot points, re-read. Report the chapter number, path and commit. |
| error `CHAPTER_EXISTS` | That chapter is already saved. Use `revise: true` only if the owner wants a revision. |
| error `CHAPTER_NOT_FOUND` | `revise` was given for an unsaved chapter. Save it normally. |
| error `CHAPTER_INVALID` | Bad text, title or number (for example skipping ahead). Report the message and fix it with the owner. |
| error `PLOTPOINT_UNKNOWN`, `PLOTPOINT_CLOSED` | A listed plot point does not exist or is already closed. Correct the lists. |
| error `WRITES_DISABLED`, `WRONG_MODE` | Writes are off, or `story.yaml` is not `mode: guided`. Nothing was written. |
| error `COMMIT_CONFLICT` | The branch moved after you read it. Nothing was written. Re-ground with `get_scene_context`, then dry-run again. |
| error `COMMIT_UNVERIFIED` | A commit landed (`details.commit_sha`) but did not re-read as sent. Never report it as saved; re-ground, check the files, and tell the owner. |
| error `CONFIG_INVALID` | `story.yaml` is invalid. Nothing was written. Report the message; the owner fixes `story.yaml`, then re-ground and dry-run again. |

Never claim a save succeeded unless the result says `SAVED` and `verified: true`.
