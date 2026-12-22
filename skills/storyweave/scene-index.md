# Scene index: finding moments by meaning

The scene index lists what happens in each transcript package (`TX-…`), scene by scene, with the message numbers. `continuity_lookup` matches words; the index adds the words someone would use to describe a moment. `semantic_index: pending` on a package only means nobody has written its index yet. **Nothing is blocked by it**: never report it as a failure or a stuck queue.

## When

Only when the owner asks ("index the transcripts", "do the semantic indexing"{{INDEX_HINT}}). It is one job: work through every pending package without stopping between them, unless they named one.

## Steps

1. `get_sync_status` gives `next_packages_to_index`, oldest first.
2. **Read the whole package** with `read_transcript`, following `next_from` until `complete` is `true`. Never index from memory, search excerpts or a ledger entry.
3. **Split it into scenes.** Start a new one when the place, time, company or subject changes: often 10 to 40 messages. Scenes cover every message once, in order. Out-of-character planning is a scene too: say so in its title.
4. **Describe each scene** only as the messages show it:
   - `when`: story date and time as stated. If a scene states none, give the last stated time as "after 15:42", or "not stated".
   - `who`: people taking part, by registered name. Not people merely mentioned; put those in `topics`.
   - `topics`: words someone would search for, including ones the text does not use.
   - `summary`: what happens, in a few plain sentences. No guesses about motives, feelings or who knows what, and no resolving of open questions.
5. Call `save_scene_index` without `apply` to check it, then with `apply: true`. Go on to `still_pending.next`.
6. Report once at the end: packages indexed, and any left with the reason.

## Using it

A `continuity_lookup` hit with authority `scene_index` tells you where to look. Open its `Package` and message numbers with `read_transcript` before a character relies on it or anyone is quoted. It is not canon and not evidence of what a character knows.

## Results

| Result | Meaning |
|---|---|
| `INDEXED` with `verified: true` | Saved, and the package is marked done. |
| `DRY_RUN` | Valid, but nothing written. |
| `ALREADY_INDEXED` | This exact index is already saved. |
| error `SCENE_INDEX_INVALID` | Usually a gap, overlap or early stop; `details.expected_from` is the next message to cover. Read that part; never stretch a scene over messages you have not read. |
| error `SCENE_INDEX_EXISTS` | It already has a different index. Use `replace: true` only to correct it. |
| error `SCENE_INDEX_CONFLICT` | Another write landed first. Nothing was written; call again. |
