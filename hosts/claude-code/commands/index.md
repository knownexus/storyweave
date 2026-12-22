---
description: Write the scene index for transcript packages that do not have one yet
argument-hint: "[TX-… ID, or nothing for all pending]"
---

Follow the `storyweave` skill's scene index guide. The owner has asked for this indexing. ${ARGUMENTS:+They said: "$ARGUMENTS".}

1. Call `get_sync_status` and take `next_packages_to_index`, oldest first, or only the package the owner named.
2. For each one, read all of it with `read_transcript`, then call `save_scene_index` without `apply`, fix anything it refuses, and call it again with `apply: true`.
3. At the end, report the packages indexed (only those with `INDEXED` and `verified: true`) and any left, with the reason.
