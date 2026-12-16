---
description: Look up an established fact in the canon, with citations
argument-hint: "<name, fact or phrase>"
---

Use the `storyweave` skill. Call `continuity_lookup` with `query` set to: $ARGUMENTS

Answer from the returned cited lines only. For each point give the file path and line range. If the result is `NO_MATCH`, try one alternate wording, then say the fact is not recorded; do not invent an answer and do not treat a miss as proof the fact is absent from canon. Reuse the `grounding_sha` from this session's earlier `get_scene_context` as `pinned_sha` if there is one.
