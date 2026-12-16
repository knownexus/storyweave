# Plan: "Storyweave" — a generic story-canon project derived from Pathweave

(Working name `storyweave`; rename freely.)

## Context

Two repos currently make up a single, story-specific system:

- **pathweave** (`/home/nexus/repos/pathweave`): Markdown/YAML canon repo for the Primal Hunter "Pathweave multiverse" roleplay. Python 3 + Node 22 tooling, CI validators, a static reference site. GitHub `main` is the source of truth.
- **pathweave-plugin** (`/home/nexus/repos/pathweave-plugin`): a Cloudflare Worker MCP server (16 tools, `lib/*.mjs`) that reads and writes the canon repo, plus a ChatGPT/Codex plugin whose single skill (15 guides) teaches the model how to use the tools. It is not a Claude Code plugin.

Most of the *framework* is generic, but it is tangled with story-specific content and hardcoded logic (Phill, Vex, ASCENDANT, the MST clock, age facts, Order covers, voice rules). The goal is a new project you can clone for any story or series, populate with that story's information, and get the same continuity, transcript, checkpoint and validation behaviour.

Decisions already made: template repo + generic server; host-neutral core with ChatGPT/Codex and Claude Code wrappers; story-specific logic becomes schema-validated config, not code.

## What carries over, what is replaced

| Area | Source | Treatment |
|---|---|---|
| Canon router + isolation (`control/branch_registry.yaml`) | pathweave | Keep. Rename IDs; support N canons (e.g. `main`, alt-timelines) |
| Numbered canon file set `00_CURRENT_STATE` … `12_TRANSCRIPT_INDEX` | pathweave `canons/ASCENDANT` | Keep as empty templates with front-matter and section prompts |
| Authority order + PENDING ledger | `control/00_README_INDEX.md` | Keep; make the order configurable in `story.yaml` |
| Transcript packages/shards/captures + validators | `control/tools/*transcript*.py`, manifests | Keep as is (already generic schemas `pathweave-transcript-package/v1`) |
| `startup_check.py`, `scene_registry.py`, `scene_continuity_guard.py`, `validate_pathweave.py` | pathweave | Keep; remove hardcoded paths and character names |
| `transcript_voice_lint.py`, `startup_check` voice blocks | pathweave | Make rule-driven from `config/voice.yaml` |
| Reference site `site/` | pathweave | Keep pipeline (`build.mjs`, `markdown.mjs`, `records.mjs`, `publish.json`); drop `people/prices/timetables` unless a story opts in via plugins |
| Pinned-SHA GitHub retrieval, capture/checkpoint transaction, session card, handoff | plugin `lib/pathweave.mjs`, `checkpoint*.mjs`, `auto-transcript.mjs`, `session-card.mjs` | Keep; parameterise repo owner/name/canon |
| Knowledge/witness validation engine | `validation-engine.mjs`, `knowledge-records.mjs`, `validation-authority.mjs` | Keep; this is the most valuable generic piece |
| `mst-date.mjs`, `age-facts.mjs`, `order-covers.mjs`, `stat-sheets.mjs`, `voice-checks.mjs`, `render-character.mjs` | plugin | Replace with config-driven equivalents (below) or optional modules |
| Skill guides (`bounded-turn`, `recovery`, `auto-transcript`, `checkpoint-save`, `knowledge-boundaries`, `lore-authoring`, `rate-settings`, `system-notices`, `session-workflows`) | plugin `plugin/skills/pathweave/` | De-brand and keep |
| Skill guides `dialogue-guidance`, `reaction-calibration`, `combat`, `background-initiative` | plugin | Rewrite as generic templates whose specifics come from the canon's config |
| Canon content, `chapters/`, `reference/Primal_Hunter_Canon`, `history/`, `docs/canon-drafts` | both | Do **not** copy. Replaced by empty scaffolds and an example canon |
| Next/Sites scaffold (`app/`, `components/`, `db/`, `drizzle/`) | plugin | Drop; keep only the Worker entry and status page |

## Target layout

```
storyweave/
  story.yaml                  # name, canon ids, authority order, repo owner/name, host config
  config/
    calendar.yaml             # in-world clock: epoch, units, month/year lengths, format
    voice.yaml                # per-character voice rules, forbidden phrases, signature tokens
    knowledge.yaml            # knowledge-state kinds, communication channels, witness rules
    entities.yaml             # entity kinds + aliases (characters, factions, places, items)
    mechanics.yaml            # stat/power-system schema (optional)
    content_policy.yaml       # what the site/exports must filter (replaces dropLines regexes)
  schemas/                    # JSON Schema for every config + canon front-matter
  control/                    # router, session rules, command reference, runtime contracts
    branch_registry.yaml
    tools/                    # python validators and transcript tooling
  canons/
    MAIN/ 00_CURRENT_STATE.md … 12_TRANSCRIPT_INDEX.md, character_sheets/, registry/, transcripts/
    EXAMPLE/                  # tiny worked example (fictional) that passes every validator
  reference/                  # source-material drop zone + index builders
  site/                       # optional reference-site builder
  server/                     # host-neutral MCP core (TypeScript/ESM), Worker + stdio entrypoints
  hosts/
    chatgpt-codex/            # plugin.json, .app.json, .codex-plugin, hosting.json
    claude-code/              # .claude-plugin/plugin.json, .mcp.json, skills/, commands/
  skills/storyweave/          # single source of skill text, built into each host dir
  scripts/                    # init-story, build-hosts, smoke
  docs/                       # SETUP, POPULATING, CONTRACTS, MIGRATING-FROM-PATHWEAVE
  tests/  .github/workflows/
```

## Config-driven replacements for hardcoded logic

- **Clock** (`mst-date.mjs`, `control/tools/mst_date.py`): `calendar.yaml` defines epoch, units, days per month/year and a display format. One parser/formatter implementation in each language (or one shared JS module called by Python via a tiny CLI) reads it. Tests use the Pathweave calendar (360-day years, Integration Day as day 0) as a fixture to prove parity.
- **Age facts** (`age-facts.mjs`): becomes a generic "derived facts" rule: birth/event anchor + calendar → computed age/duration, declared per entity in `entities.yaml`.
- **Voice** (`voice-checks.mjs`, `transcript_voice_lint.py`): rule types (`forbidden_phrase`, `required_token`, `no_profanity`, `format_marker`) listed per character in `voice.yaml`; both linter and server read the same file.
- **Covers/aliases** (`order-covers.mjs`): generalise to an alias/cover table in `entities.yaml` (`public_identity`, `true_identity`, `who_knows`), feeding the knowledge engine.
- **Stat sheets / mechanics**: optional `mechanics.yaml` schema; sheets validated against it. Skipped entirely for stories without a power system.
- **Server instructions**: generated from `story.yaml` + a template, not a string literal in `pathweave.mjs`.

## Phases

1. **Fork & strip (skeleton)**: copy framework files only (list above) into the new repo; delete all story content; replace names via `story.yaml`. Keep every validator green on an empty canon.
2. **Config + schemas**: write the six config files and JSON Schemas; refactor tools in pathweave `control/tools/` and plugin `lib/` to read them. Parity tests against the Pathweave fixtures.
3. **Server core**: extract `pathweave.mjs`, checkpoint, capture, knowledge engine and session tools into `server/`, parameterised by `story.yaml` (repo owner/name, canon id, token env vars). Keep the 16-tool surface; rename `get_scene_context` etc. only if needed. Keep `PATHWEAVE_CHECKPOINT_WRITES` → `STORYWEAVE_CHECKPOINT_WRITES` with a compatibility alias.
4. **Skill + hosts**: de-brand and consolidate the skill into `skills/storyweave/`; build script emits the ChatGPT/Codex bundle (reusing the manifests in `pathweave-plugin/plugin/`) and a Claude Code plugin (`.claude-plugin/plugin.json`, `.mcp.json`, skills, slash commands wrapping `[[start]]`, `[[refresh]]`, `/transcript`, `/noncanon`).
5. **Onboarding flow**: `scripts/init-story` asks for title, canon names, calendar, cast; writes `story.yaml`, config stubs and canon scaffolds. `docs/POPULATING.md` gives the order to fill things in: entities → relationships → timeline → rules → glossary → voice → knowledge states → first CURRENT_STATE.
6. **Example canon + site (optional module)**: fictional `EXAMPLE` canon exercising every file type; port `site/` with content filtering driven by `content_policy.yaml`.
7. **Migration note** (optional): `docs/MIGRATING-FROM-PATHWEAVE.md` mapping old paths/IDs (`ASCENDANT`, `MAIN`/`ALT`) to the new layout; Pathweave itself can later be re-based on the framework as just another story instance.

## Risks / open items

- Scope of refactor in `pathweave.mjs` and `validation-engine.mjs` is the main cost; they embed canon assumptions. Mitigate with the parity fixtures (`tests/validation-cases.json`) before and after.
- Two languages (Python tooling, JS server) currently duplicate logic (e.g. MST date). Decide in phase 2 whether to consolidate on one.
- Content policy: pathweave contains adult material and private filters; keep the policy mechanism but ship no such content.
- Deployment: plugin is deployed via Sites/Plugin Creator, not GitHub. The new project needs its own deploy story (Cloudflare Worker via wrangler is the likely default).
- Repo naming, license and public/private visibility are yours to decide.

## Verification

- `scripts/init-story` on a clean checkout produces a repo where all validators (`validate_*.py`, transcript checks, scene registry `--check`) and `node --test tests/*.test.mjs` pass.
- `EXAMPLE` canon passes validators, and the server's read tools return sensible context for it against a local fixture repo.
- Parity: the Pathweave calendar/voice/knowledge fixtures produce identical outputs from the new config-driven code.
- Smoke: run the MCP server locally (stdio) and call `get_scene_context`, `advance_transcript` (dry run) and `validate_draft`; load the Claude Code plugin and confirm skill + commands appear.
- Grep the new repo for `Phill|Vex|ASCENDANT|Pathweave|Primal` to confirm no story leakage.
