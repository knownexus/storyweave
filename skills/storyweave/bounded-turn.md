# Bounded turn procedure

This procedure is for story turns: a roleplay reply or a guided passage. Maintenance the owner asks for (imports, captures, checkpoints, syncs) follows [multi-step jobs](SKILL.md#multi-step-jobs) instead and runs until the job is done.

The tools retrieve evidence and save authorized data. You write the reply in the conversation. Do not search for an "advance scene" tool and do not call tools to obtain narrative.

For an ordinary turn:

- **Existing grounded scene:** reuse its packet and `grounding_sha`. No routine reload.
- **Evidence:** only focused missing facts, one `continuity_lookup` per distinct fact. Reuse exact evidence already opened at the pin.
- **Knowledge:** one `get_knowledge_context` when the reply turns on who knows what.
- **Draft:** write one playable response, check it against the opened evidence, optionally run `validate_draft` once on it, present it.

Most turns need no tool call at all. Treat five tool calls as the normal per-turn ceiling, not a target. If a mandatory check cannot be completed in that effort, stop with one focused out-of-character question; never skip an essential check and never cycle through tools. A fact you can get by reading the transcript in full ([transcript retrieval](transcript-retrieval.md)) is not a reason to stop: read it.

## Stopping rules

- A successful `get_scene_context` is complete grounding. Do not call it again because another user turn arrived.
- `NO_MATCH` from `continuity_lookup` means nothing matched those words. Try alternate names or keywords once; then say the fact is unrecorded rather than inventing it. If `index.not_searched` lists files, or `index.status` is `absent` or `unavailable` (transcripts were not searched), say the search was incomplete instead of calling the fact unrecorded.
- `transcript_evidence` is what was said in a session. Use it for callbacks and exact wording; it does not prove who knows something, and it is not canon until synced. Canon results win when they disagree.
- An error from a tool is read once: report the returned `code` and `message`, then follow [recovery](recovery.md). Malformed arguments earn one corrected attempt. Authentication, permission and configuration errors need a real fix, not repeated identical calls.
- An explicit owner request to start, retry or check why is a new turn and always gets its call.

## Saved endpoint consistency

`get_scene_context` returns `scene` (parsed from the state file) and `current_state`. Resume from the state's `**Saved endpoint:**` and its active resume instruction, never from a section labelled earlier, superseded or historical. If you cannot establish one single latest saved endpoint, fail closed: do not resume from an older checkpoint, do not invent participants or the last dialogue, and explain the narrow uncertainty out of character.

## Final response

Present one reviewed response. Keep checks quiet. Never follow a response with an out-of-character retraction and a rewrite.
