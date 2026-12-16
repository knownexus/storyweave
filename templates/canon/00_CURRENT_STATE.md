# {{CANON_ID}} — 00_CURRENT_STATE

**BRANCH GUARD:** {{CANON_ID}} persistent canon only. Never use this file to update any other canon.

**Current checkpoint:** `{{PREFIX}}-CP-YYYYMMDD-001` — TODO (scene / location / in-world time)
**Saved endpoint:** `TX-{{PREFIX}}-YYYYMMDD-001` msg 0001 — TODO (where the last saved message left the scene)
**Last complete safe-canon sync:** none yet
**Provenance:** TODO (source export, who ruled it canon)

## Resume instruction

**Location:** TODO

**Time:** TODO (format per `config/calendar.yaml`)

**Present:** TODO

**Scene IDs** (generated from `registry/locations.yaml` by `control/tools/scene_registry.py --write`; edit the registry, not this block):

```yaml
scene:
  checkpoint: {{PREFIX}}-CP-YYYYMMDD-001
  location_id: LOC-todo
  present: []
  endpoint: TX-{{PREFIX}}-YYYYMMDD-001#0001
```

**Unresolved continuity:** see `05`.

**Knowledge:** who knows what that matters for the next scene (see `07a`).
