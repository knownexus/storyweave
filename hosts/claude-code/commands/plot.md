---
description: List the story's plot points, or propose adding one (guided mode)
argument-hint: "[what to remember for later]"
---

Follow the `storyweave` skill's plot points guide (guided mode).

- **No arguments:** call `list_plot_points` and show each point in one line: ID, title, type, status and target. Mark the ones in `due`, and give `current_chapter`.
- **With text:** the owner wants this remembered for later: $ARGUMENTS
  1. Choose `title`, `type`, `target`, `involves` and `note` from that text as the guide describes, asking only if something is unclear. Do not add anything the owner did not say.
  2. Call `update_plot_points` with one `add` op and `apply` omitted. Show the owner the dry-run change (the new ID and fields) in one or two lines.
  3. Call again with `apply: true` only when the owner agrees. Report the ID and commit only for `UPDATED` with `verified: true`; otherwise report the exact status or code and say nothing was saved.

If the result is `WRONG_MODE`, say that plot points need `mode: guided` in `story.yaml`.
