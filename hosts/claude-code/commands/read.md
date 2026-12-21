---
description: Read the exact saved wording of a transcript capture or package
argument-hint: "[CAP-… or TX-… ID, optionally #message] [last N | from-to]"
---

Follow the `storyweave` skill's transcript retrieval guide. The owner said: "$ARGUMENTS"

1. If no ID was given, call `read_transcript` without `id` and show the newest captures, packages and the saved endpoint; then read the one the owner wants (the newest capture if they asked for "the latest").
2. Otherwise call `read_transcript` with that `id`, plus `last` or `from`/`to` if the owner gave them. While `complete` is `false`, keep calling with `from: next_from` until you have the range they asked for.
3. Show the messages verbatim with their numbers and roles. Never paraphrase or fill gaps. Say that transcripts are evidence of what was said, not canon.
