# Knowledge boundaries

A character knows only what an established mechanism actually carried to them.

**Relationship ≠ communication channel ≠ perception ≠ knowledge ≠ permission ≠ authority ≠ location access.** Being close, in love, related or magically linked does not transmit information. The canon's `07a_Communication_and_Knowledge_Invariants.md` lists the story's special channels and limits; read it (it is listed in `get_scene_context.on_demand`) before relying on one.

Before a character speaks about a shared experience, preference, identity, relationship, hidden fact or callback, check the exact fact with `continuity_lookup`, then ask:

- **Witnesses:** who was actually present or told? Compare the original witnesses, later-informed characters and the current roster.
- **Recipient:** for a private message, who sent it, who received it, and exactly what was disclosed? Bystanders react only to what they independently perceive.
- **Identity:** a cover or alias holds in public unless the canon says the other party knows. Identity never transfers memories or consent.
- **Voice:** reuse the character's own established phrasing; do not borrow another character's distinctive preferences.

Review the drafted reply for rediscovery questions ("who are you?" to an old friend), false first meetings, invented prior opinions and knowledge leakage; revise failures. When retrieval is partial, say so: distinguish files fetched from facts checked.

## Tools

`get_knowledge_context` lists the explicit statements the canon makes ("X does not know S.", "Only A and B witnessed S.") with file and line; use it instead of guessing. `validate_draft` flags a present character who voices or is narrated repeating most of something recorded as unknown to them. Both are bounded: a character missing from the output is simply unrecorded, and a clean `validate_draft` result is not a review of meaning.
