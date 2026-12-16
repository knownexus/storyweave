---
description: Ground the story session from the canon repository and report the saved scene
argument-hint: "[canon id]"
---

Start (or restart) the persistent story session "{{STORY_TITLE}}" using the `storyweave` skill.

1. Call `get_scene_context` once. If `$ARGUMENTS` names a canon, pass it as `canon`.
2. Resume only from the returned saved endpoint and active resume instruction, as the skill's bounded-turn guide describes. If the tool fails, follow the skill's recovery guide and report the returned code once.
3. Reply with a short orientation: canon, pinned commit (first 7 characters of `grounding_sha`), saved endpoint, location, who is present, the in-world time, and any PENDING ledger entries. Do not start the story or write in character until the owner continues.
