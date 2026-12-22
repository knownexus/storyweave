# Transcript retrieval: reading saved wording directly

`read_transcript` returns the exact saved text of a transcript, message by message: a live capture (`CAP-…`) or an imported package (`TX-…`). Use it whenever you need **complete** text. `continuity_lookup` only returns search excerpts: it finds *where* something was said, and `read_transcript` gives you all of it.

## When

Use it without asking the owner, whenever the work needs saved wording:

- finding a boundary: the last saved message before importing more transcript, or the message a saved endpoint names
- quoting an earlier line exactly (a callback, a promise, a name someone used)
- checking that an import or capture landed as sent
- the owner asks what was said, or asks for "the whole thing"

Excerpts are never a reason to stop and ask. If `continuity_lookup` shows that a passage exists, open it here.

A `continuity_lookup` hit with authority `scene_index` is a summary from the [scene index](scene-index.md). Its heading gives the message numbers and its `Package` line the ID: open them here with `from` / `to` before quoting or relying on it.

## How

1. **Don't know the ID?** Call `read_transcript` with no `id`. It lists the newest captures and packages and the state's `saved_endpoint`.
2. **End of a transcript:** `id` plus `last: N` (for example `last: 2` gives the final user message and the reply after it).
3. **One message:** the endpoint form `CAP-…#0199` returns message 199.
4. **A range:** `from` / `to` (1-based, inclusive).
5. **Long transcripts:** each reply holds whole messages up to `max_chars` (default 60,000, maximum 200,000). If `complete` is `false`, call again with `from: next_from` until it is `true`. Keep going without asking; paging is one job.
6. Reuse `grounding_sha` as `pinned_sha` while you work, so every page comes from the same commit.

## Rules

- Quote what it returns verbatim. Never paraphrase, join or "tidy" transcript text, and never fill a gap with reconstructed wording.
- A transcript is evidence of what was said, not canon. Canon files win when they disagree; promoting what was said is a checkpoint or sync.
- `TRANSCRIPT_NOT_FOUND`: list the IDs (no `id`) and use one that exists. `TRANSCRIPT_RANGE`: `details.total_messages` gives the length.

## If the tool is not available

Read the file with whatever GitHub access you have: captures are at the canon's `capture_root` (in `control/branch_registry.yaml`) as `<ID>.md`, and packages are listed in `canons/<CANON>/transcripts/packages.yaml` with a manifest naming their shards. Messages start at each `### USER` / `### ASSISTANT` heading. Say which commit you read.
