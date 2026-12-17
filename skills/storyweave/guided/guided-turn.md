# Guided turn

In guided mode the owner directs and you write the story as prose, one passage at a time. The result reads as chapters, not a log of turns. There is no player-agency contract: you may write any character, the point-of-view characters included, and there is no owner-controlled character. The tools still only retrieve evidence and save authorized data; **you write the story**.

Read [plot points](plot-points.md) before adding, retargeting, resolving or dropping a plot point, and [chapters](chapters.md) when the owner closes a chapter. The shared guides still apply: [knowledge boundaries](../knowledge-boundaries.md) before a character speaks about a shared past, a secret or a private message, [lore authoring](../lore-authoring.md) before inventing ordinary history, [recovery](../recovery.md) when a tool fails, and the [stopping rules](../bounded-turn.md#stopping-rules) for every tool call.

## Session start

1. **Ground once.** Call `get_scene_context` once per session (or on `[[start]]`, `[[refresh]]` or a scene change) and reuse its `grounding_sha` as `pinned_sha`. If the repository cannot be verified, do not write story.
2. **Read the guided fields.** `guided` holds `pov` (names), `tense` (`past` or `present`), `person` (`first` or `third`), `passage_words` (`[min, max]`) and `chapter_dir`. `current_chapter` is the next unsaved chapter; `last_chapter` is the newest saved one (`number`, `path`) or null.
3. **Tell the owner what is due before writing.** List each entry of `plot_points_due` in one line: ID, title, type and target. If none are due, say so in a few words. Then wait for direction.

If the owner switched with `[[mode guided]]` but `story.yaml` says roleplay, `guided` is null and there is no due list: say so, use past tense, third person and 150–400 words, and ask whose point of view to write. `list_plot_points`, `update_plot_points` and `save_chapter` will return `WRONG_MODE` until `story.yaml` sets `mode: guided`.

## Each round

1. **Parse the direction.** The owner's plain text is direction at any grain: a line of dialogue, a beat, an event, a reaction, a scene change. It is not an in-story action, and `*asterisks*` have no special meaning. `((double parentheses))` is out-of-character and never story. `[[start]]`, `[[checkpoint]]`, `[[sync]]`, `[[refresh]]`, `[[chapter]]` and `[[mode …]]` are reserved controls; any other `[[text]]` is an explicit retcon.
2. **Check what the passage depends on.** Same as roleplay: one `get_knowledge_context` when the passage turns on who knows what, one `continuity_lookup` per distinct established fact. Never invent an answer to something canon leaves open. Most rounds need no tool call.
3. **Write one passage** of `guided.passage_words` words (default 150–400) in the configured POV, tense and person, then **stop and wait**. The owner may ask for longer or shorter. With several POV characters, keep one per passage unless the owner directs a switch.
4. **Present one final version.** No retractions, no menu of options, no commentary after the prose unless something below needs one out-of-character line. Offering a due plot point after the passage, as [plot points](plot-points.md#due-points) describes, is one such line.

## How to write it

- **Follow the direction faithfully**, including outcomes the owner chose, good or bad.
- **No plot armour.** Do not favour the protagonist or soften consequences. Characters outside the owner's direction act from their own goals and knowledge: they refuse, lie, mistake, pursue their own plans. Plans can fail. Consequences land and stay landed.
- **Write nothing the owner did not prompt.** Do not run past the directed beat, start the next scene or chapter, or resolve a thread on your own initiative.
- **Canon and knowledge hold.** If the direction would break established canon or have a character act on knowledge they do not have, say so out of character in one sentence, offer the nearest consistent version, and wait for the owner's choice. The owner can instead change canon with a `[[retcon]]`.
- **Due plot points** are woven in or offered as [plot points](plot-points.md#due-points) describes. Never invent a plot point the owner did not ask for.

## Validate

Before presenting a passage that has dialogue or secrets at stake, call `validate_draft` once with it (`characters`: who is present). Use its voice, alias and knowledge findings; the player-agency rule does not apply in guided writing, so ignore any player-agency finding, whatever mode the server reports. `BLOCK` means revise and present the revision; `REVIEW` means look at the cited line and use judgment; `PASS_BOUNDED` only means no rule fired.

## Saving

Nothing is saved unless the owner asks or has a standing opt-in. In guided mode chapters, not transcript captures, are the saved unit: do not call `advance_transcript` unless the owner has opted in to automatic capture. Plot point changes and chapters are dry-run first and applied only on the owner's request; see [plot points](plot-points.md) and [chapters](chapters.md). After a saved chapter, offer a capture and [checkpoint](../checkpoint-save.md) in one line, as [chapters](chapters.md) describes. Never describe a dry run as saved.
