---
description: Close the current chapter and save it (guided mode: dry run, review, then commit)
argument-hint: "[chapter title]"
---

Follow the `storyweave` skill's chapters guide (guided mode). The owner has asked to close this chapter.

1. Propose a title${ARGUMENTS:+ (the owner suggests "$ARGUMENTS")} and a one-line summary.
2. Assemble the chapter's accepted passages verbatim and in order, leaving out direction, `((notes))` and out-of-character lines. If part of the chapter is not visible, say what is missing and ask; never reconstruct it.
3. Ask which plot points the chapter advanced and which it resolved, suggesting from `plot_points_due`.
4. Call `save_chapter` with `title`, `text` and the plot point lists, `apply` omitted. Show the owner the returned path and plot point changes.
5. Call it again with the same arguments and `apply: true` only when the owner agrees. Report the chapter number, path and commit only for `SAVED` with `verified: true`; otherwise report the exact status or code and say nothing was saved.

Then wait for the owner to direct the next chapter's first passage.
