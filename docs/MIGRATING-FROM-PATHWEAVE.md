# Migrating from Pathweave

Storyweave was derived from the Pathweave canon repository and its MCP plugin (`pathweave-plugin`). This note maps old names to new ones and says plainly what does **not** carry over. There is no automated migration, and nothing here was run against the real Pathweave repository: treat it as a checklist to verify, not a tested procedure.

## Read this first

- **Pathweave can keep running unchanged.** Nothing in Storyweave touches it. Migrating is optional.
- **Storyweave does not read Pathweave's file formats as they stand.** Its tools and server accept only `storyweave-*` schema names:

  | Pathweave | Storyweave |
  |---|---|
  | `pathweave-live-capture/v1`, `/v2` | `storyweave-live-capture/v1`, `/v2` |
  | `pathweave-live-capture-manifest/v2` | `storyweave-live-capture-manifest/v2` |
  | `pathweave-transcript-package/v1`, `-index/v1` | `storyweave-transcript-package/v1`, `-index/v1` |
  | `pathweave-scene-registry/v1` | `storyweave-scene-registry/v1` |
  | `pathweave-active-scene/v1` | `storyweave-active-scene/v1` |

  Captures and packages are immutable and carry content hashes, so rewriting their schema line changes their hashes and breaks the "never edit" rule. Existing Pathweave transcripts should therefore stay in the Pathweave repository as history. A compatibility reader that accepts the old schema names has **not** been written.
- **Checkpoint IDs and transcript IDs use different prefixes in Pathweave** (`ALT-CP-…` checkpoints, `TX-ASC-…` and `CAP-ASC-…` transcripts, from the canon's `legacy_id` and its short ID). Storyweave uses one `prefix:` per canon for all of them (`EX-CP-…`, `TX-EX-…`, `CAP-EX-…`). Pick the transcript prefix (`ASC`) so new IDs continue the existing series. New checkpoints then start at `ASC-CP-<date>-001`, because the server only counts IDs that carry the canon's own prefix. Old `ALT-CP-…` entries stay in the ledger as history.

## What to do

Move the *story*, not the machinery. A sensible order:

1. **Start a new Storyweave repo** from this template (`docs/POPULATING.md`, steps 0–2). Keep Pathweave as the archive.
2. **Register the canon** with `python3 scripts/init_canon.py ASCENDANT --prefix ASC`.
3. **Copy content, not formats.** Bring the numbered files across by hand or script and fix them up as you go:
   - the checkpoint, endpoint and sync lines in `00_CURRENT_STATE.md` (new prefix, new schema names);
   - the characters, locations and aliases into `registry/characters.yaml` and `registry/locations.yaml` (Storyweave resolves scene IDs only through these);
   - knowledge statements into `07a` in the fixed sentence grammar (`POPULATING.md`, "Knowledge records").
4. **Run the checks** after each step: `scripts/validate_storyweave.py`, `scene_registry.py --check`, `calendar_tool.py --check`.
5. **Leave transcripts behind**, or re-import the original exports (the raw chat files, not Pathweave's `TX-` packages) into the new repo's `transcripts/inbox/` so Storyweave packages them under its own schema.

## Mapping

### Layout

| Pathweave | Storyweave |
|---|---|
| `control/branch_registry.yaml` (`ASCENDANT`, `ROOT`, `legacy_id`, `legacy_frozen`, `active`, `spool_dir`, `references:`) | `control/branch_registry.yaml` with `path`, `prefix`, `status`, and `transcript: {capture_manifest, capture_root}`. Spool, `references:` and `maintenance:` keys have no Storyweave equivalent. |
| `canons/<ID>/00_…12_` numbered files | Same numbering. `02_Phill_Stat_Sheet.md` becomes `02_Stat_Sheet.md`; `07b_Mechanics_Reference.md` and the extra folders (`court_of_shadows/`, `vex_inc/`, `economy/`, …) are story content, so add them yourself if your canon needs them. |
| `control/00*_*.md` (tail monitor, capture architecture, semantic indexing, adult-content rules, …) | Replaced by `control/00b_Project_Instructions_and_Session_Rules.md` and `00c_Command_Reference.md`. The story-specific and content rules are not carried over. |
| `.github/workflows/validate_pathweave.yml` | `.github/workflows/validate.yml` and `import_transcripts.yml` |
| `repository: knownexus/Pathweave` in the registry; repository hard-coded in the plugin | `repo:` in `story.yaml` and `STORYWEAVE_REPO` for the server |

### Tooling (`control/tools/`)

| Pathweave | Storyweave |
|---|---|
| `import_transcripts.py`, `import_live_transcript_captures.py`, `live_transcript_capture.py`, `check_*`, `scene_registry.py`, `scene_continuity_guard.py`, `startup_check.py`, `transcript_voice_lint.py` | Ported with the same behaviour and the schema renames above. |
| `mst_date.py` | `calendar_tool.py`, driven by `config/calendar.yaml` (era, `zone`, year/day words, `days_per_year`). Express the Pathweave clock there and compare outputs against `test_mst_date.py` before trusting it. |
| `build_fight_list.py`, `build_experiment_list.py` | Not ported (story-specific). |
| Hard-coded voice, alias and profanity rules | `config/voice.yaml` (`characters`, `aliases`, `leak_terms`). |

### Server tools (`pathweave-plugin`)

| Pathweave tool | Storyweave |
|---|---|
| `get_scene_context`, `continuity_lookup`, `capture_visible_tail`, `prepare_checkpoint`, `save_checkpoint`, `advance_transcript`, `get_knowledge_context`, `validate_draft` | Present, same names, **different behaviour** in places: no per-chat capture receipts or gap tracking (the boundary is proven by message overlap); knowledge uses the fixed statement grammar only; `validate_draft` runs bounded rule checks, not Pathweave's assertion extraction for identity and mechanics. |
| `prepare_handoff`, `render_session_card`, `render_system_notice`, `render_character`, `manage_scenario`, `get_calibration_cases` | Not ported. |
| Age facts, Order covers, stat-sheet and MST modules | Not ported. Covers become `voice.aliases` + `leak_terms`; the rest has no replacement yet. |

### Settings

| Pathweave | Storyweave |
|---|---|
| `PATHWEAVE_CHECKPOINT_WRITES` | `STORYWEAVE_CHECKPOINT_WRITES` (no compatibility alias was added) |
| `GITHUB_TOKEN`, `GITHUB_WRITE_TOKEN` | Same names, plus `STORYWEAVE_REPO`, `STORYWEAVE_BRANCH` and `STORYWEAVE_PLAN_SECRET` |
| Skill `pathweave` (15 guides) | Skill `storyweave` (7 guides). Combat, dialogue and reaction calibration, background initiative, system notices and rate settings were not carried over; automatic-capture rate controls are in `auto-transcript.md`. |

## Verification once migrated

- `python3 scripts/validate_storyweave.py` and the per-canon checks pass.
- `python3 -m unittest discover -s control/tools -p 'test_*.py'` and `cd server && npm test` pass.
- `python3 scripts/build_hosts.py --host all`, then `/storyweave:start` in Claude Code returns the same location, time and cast as the last Pathweave checkpoint.
- `grep -rniE 'pathweave'` over your new repo finds nothing you did not intend to keep.

## Not covered

Re-basing Pathweave itself on Storyweave (so it becomes one story instance), migrating its transcript archive, and a Pathweave-schema compatibility reader are all unbuilt.
