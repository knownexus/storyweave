# Storyweave — README / Runtime Index

**Purpose:** entrypoint for any session on this story: where live authority lives and what to read next. Procedure is in `00b`; this file only routes. Replace this paragraph with one line naming the story.

## 1. Live authority

- Repository and canonical ref: `repo:` in `story.yaml` (`<owner>/<name>`, branch `main` by default).
- Sole story-canon router: `control/branch_registry.yaml` (registry-controlled paths under `canons/`). Resolve the registry's live `primary`; never cache it elsewhere.
- The live canonical ref overrides local copies, project snapshots, cached exports and archived files. If the live repository cannot be verified, do not resume persistent roleplay.

## 2. Fresh-session reading order

Before the first in-character reply:

1. Resolve the canonical ref's HEAD and pin a `GROUNDING_SHA`; never mix revisions.
2. At that SHA read `story.yaml`, `control/00b_Project_Instructions_and_Session_Rules.md` and `control/branch_registry.yaml`.
3. Resolve the canon (`primary` unless the owner selected another) and read the `startup.canon` files from `story.yaml` (by default `00_CURRENT_STATE.md`, `11_LIVE_SESSION_LEDGER.md`, `07_Rules_and_System_Mechanics.md`, `07a_Communication_and_Knowledge_Invariants.md`) plus the scene-relevant authority files.
4. Check PENDING ledger entries before trusting long-term prose for the facts they change.
5. `control/tools/startup_check.py --emit-content` performs steps 1–3 as a fail-closed gate.

## 3. Authority inside a canon (highest first)

Set by `authority_order` in `story.yaml`. Default: stat sheets, character bible, relationship map, timeline, threads, retcons, rules, glossary, chapters, summaries. PENDING ledger entries override stale prose only for the exact facts they change. `09_Open_Questions.md` is background, not authority.

## 4. Transcript evidence

Raw transcripts are exact evidence and sit above any summary. Machine routing lives in each canon's `transcripts/packages.yaml` and `transcripts/live/`; the human chronology is `12_TRANSCRIPT_INDEX.md`. Never edit package payloads or `CAP-*` capture files.

## 5. Repository areas and commands

| Area | Contents |
|---|---|
| `story.yaml`, `config/` | story manifest and per-story configuration (calendar, voice, knowledge, entities, mechanics, content policy) |
| `control/` | this manual, the registry and the tools |
| `control/tools/` | transcript, scene-registry, startup, calendar and voice tooling (Python 3; PyYAML where noted) |
| `canons/<ID>/` | one independent canon: numbered files `00`–`12`, `registry/`, `transcripts/` |
| `templates/canon/` | what `scripts/init_canon.py` renders for a new canon |
| `scripts/validate_storyweave.py` | structural validator run by CI |

Run everything locally with `python3 scripts/validate_storyweave.py` and `python3 -m unittest discover -s control/tools -p 'test_*.py'`.
