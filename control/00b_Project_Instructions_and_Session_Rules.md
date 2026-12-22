# Storyweave — Project Instructions and Session Rules

**Purpose:** authoritative operating manual for persistent roleplay and continuity on this story: checkpoints, synchronization, canon operations and handoff. Replace "this story" with its title when populating.

**Repository / canonical ref:** `repo:` in `story.yaml`
**Sole story-canon router:** `control/branch_registry.yaml`

The live canonical ref overrides conversational/model memory, project snapshots, cached exports and archived copies whenever they conflict. If live access cannot be verified, do **not** resume or mutate persistent roleplay.

---

## 1. Story-canon architecture

Story canons are independent directories inside the repository. Git branches are transaction/admin machinery only and never redefine story-canon identity. Resolve every canon ID and path from `control/branch_registry.yaml`. The registry's `primary` field is the one movable global default; do not keep a second pointer elsewhere. Each canon declares a short `prefix:` used in `TX-<prefix>-…` transcript packages and `CAP-<prefix>-…` captures.

### Hard isolation invariant

A session resolves exactly one persistent canon before roleplay or maintenance. No mutable state, ledger, capture, retcon, relationship, mechanic, thread, timeline, glossary or sheet update may cross canon boundaries unless the owner explicitly requests it. Pre-fork material may be common ancestry, but post-fork writable records stay independent.

---

## 2. Authority hierarchy

Inside the selected canon use the order in `story.yaml` `authority_order` (default: stat sheets → character bible → relationship map → timeline → threads → retcons → rules → glossary → chapters → summaries). `07a_Communication_and_Knowledge_Invariants.md` is a mandatory companion to `07`: it adds safeguards for communication, perception, knowledge and permission boundaries without creating a new authority tier. Character sheets and reference dossiers are fast-reference mirrors; they never override higher tiers, and are updated only after their sources are correct.

---

## 3. Live state, ledger and transcript

- `00_CURRENT_STATE.md` is the current snapshot and resume point. Rewrite it at each checkpoint; do not append dated sections. Header labels: `**Current checkpoint:**`, `**Latest sync attempt:**`, `**Last complete safe-canon sync:**`, `**Saved endpoint:**`.
- `11_LIVE_SESSION_LEDGER.md` holds checkpoint and sync entries. A PENDING entry has not yet been merged into long-term authority files.
- Current state plus PENDING ledger must suffice to recover the durable story state without the previous chat. If unsaved events never reached a checkpoint, say the durable record ends at the last checkpoint rather than inventing the rest.
- Transcripts are immutable evidence (`CAP-*` captures and `TX-*` packages). Exact text is never reconstructed from memory; record a precise GAP instead.
- Each package can have a scene index (`transcripts/scenes/TX-*.md`, written by `save_scene_index` when the owner asks). It is a finding aid: never canon, never quoted as wording. `semantic_index: pending` in `packages.yaml` only means it has not been written; it blocks nothing, and is never changed to `done` by hand.

---

## 4. Fresh-session startup (`[[start]]`)

Use `control/tools/startup_check.py --emit-content` when a shell with Git and GitHub access is available. It fetches the live ref into a temporary repository, verifies the fetched commit is still the ref's head, resolves the canon and checks the mandatory files from `story.yaml` `startup:`. Without a shell, perform the same gate through live GitHub tools at one exact SHA; this is an access-method alternative, never permission to use local mirrors or caches.

The gate does not replace reading the current state, PENDING ledger and scene-relevant authority, or applying the knowledge rules. Keep the SHA, files read and result as a session receipt.

Order: read `control/00_README_INDEX.md` → pin `GROUNDING_SHA` → read this manual and the registry → resolve the canon → read state, ledger, rules (+07a) → check PENDING entries → read the scene-relevant bible, sheets, relationships and threads → read chapters or transcripts only for exact older wording.

Do not assemble one startup state from several revisions of the ref. `[[start]]` is read-only and never creates a checkpoint.

---

## 5. Read-only reload (`[[refresh]]`)

`[[refresh]]` pins the current head as a new `GROUNDING_SHA` and re-reads the registry, state, ledger, rules and relevant canon at that one SHA. It does not write. If newer durable state conflicts with unsaved conversation events, report the conflict instead of overwriting either side. `/reload` is the light version for rule/tooling changes: list paths changed since `GROUNDING_SHA`; if the canon changed outside `transcripts/` and `12_TRANSCRIPT_INDEX.md`, stop and ask for `[[refresh]]`, otherwise re-read only the changed `control/` files.

---

## 6. Continuity and knowledge discipline

A character knows only what an established mechanism carried to them (`07a`, `config/knowledge.yaml`). Relationship, channel, perception, knowledge, permission and authority are separate. Unknowns stay unknown: never invent an answer to an open question. Check the exact relevant fact in the pinned canon before a character speaks about a shared experience, preference, identity or callback.

---

## 7. Roleplay portrayal and player agency

Portray each character from their bible entry and `config/voice.yaml`, with independent voice and motives. Do not speak, decide or feel for the player's character unless the owner asks. Keep the active scene's location, time, cast and endpoint from `00_CURRENT_STATE.md` unless the player moves them.

---

## 8. Story-specific channels

Document here (and in `07a`) every special communication or messaging channel in this story: who can use it, what it carries, its limits, and how it appears in the transcript. Delete this paragraph if there are none.

---

## 9. OOC and control syntax

- `*single asterisks*` = character action/narration; plain text after an action is spoken dialogue by the followed character.
- `((double parentheses))` = OOC instruction; never an in-story event or character knowledge.
- Other `[[double bracket]]` content = explicit retcon/canon replacement, except the exact standalone controls `[[start]]`, `[[checkpoint]]`, `[[sync]]`, `[[refresh]]` (case-insensitive after trimming), which are always OOC.

---

## 10. Write concurrency and transaction rules

Before any persistent write: resolve the current head as `WRITE_BASE_SHA`; if it moved, re-read every affected target and reconcile before editing; never overwrite a file whose blob changed since it was read.

**One operation = one commit.** Land a multi-file checkpoint, sync or maintenance write as one commit (parent `WRITE_BASE_SHA`, non-force lease) or squash-merge a temporary branch and delete it. Never a series of one-file commits. Commit titles follow `00c` §12. After the write, re-read the resulting commit and every changed target before claiming success.

The visible-tail capture (`/transcript`) is the one exception: a single create-file call adds a new immutable `CAP-*` path. If the create fails because the path exists, another writer took that sequence number; take the next one.

If any target is uncertain or verification fails, do not mark the ledger item MERGED.

---

## 11. Durable quick save (`[[checkpoint]]`)

1. Re-ground affected live files against the current head.
2. Capture the visible tail first (its own commit), then re-resolve the head as write base. If exact text is unavailable, record a GAP.
3. Rewrite `00_CURRENT_STATE.md` as the current snapshot; then run `control/tools/scene_registry.py --write` and `--check`.
4. Append a PENDING checkpoint entry to `11_LIVE_SESSION_LEDGER.md` with only supported changes: facts, mechanics, relationship/knowledge changes, thread movements, corrections, uncertainties and affected targets.
5. Land steps 3–4 as one commit `<CANON> checkpoint CPnnn: <scene>`.
6. Re-read state, ledger, capture and the resulting commit. Only then report success.

Do not advance the story during maintenance.

---

## 12. Full synchronization (`[[sync]]`)

A sync merges every safe PENDING change into long-term authority.

1. Capture first (§11 steps 1–2); fold any unsaved changes into this sync's commit.
2. Re-ground every affected target at the current head.
3. Work whole PENDING entries oldest first; the rest stay PENDING and are named in the report. For each, find the exact authority files it changes and never broaden it past its source.
4. Update higher-authority files first, then mirrors.
5. Keep uncertain or unsupported changes PENDING/PARTIAL.
6. Verify every target by re-reading it. Mark an entry MERGED only when each target on its `Targets:` line holds the new fact and directly contradicting lines are marked superseded. The first word of `**Status:**` is the label rotation reads: MERGED once the entry's own facts are all in place, PARTIAL only while the entry itself still has unmerged deltas, which it names.
7. Update scene registry and time line if the scene changed.
8. Land everything after the capture as one commit `<CANON> sync SYNCnnn: [CPnnn] <summary>`, then verify.
9. **Rotation is automatic.** When a push leaves the startup core set above 135 KiB, CI (`rotate_ledger.yml`) runs `control/tools/rotate_ledger.py`: the exact ledger is archived verbatim to `ledger_archive/`, and the live ledger keeps its metadata, the current checkpoint and sync, and every entry not labelled MERGED/COMPLETE/SUPERSEDED/RESOLVED/HISTORICAL. Do not rotate by hand; re-read the branch before the next write. If CI reports nothing to rotate, label merged entries (step 6) or condense the state.

---

## 13. Canon operations

- **Select/list:** resolve canon IDs case-insensitively from the registry.
- **Create:** only on the owner's explicit request. Checkpoint first if the source has unsaved events, then run `python3 scripts/init_canon.py <ID> --prefix <XX>` (renders templates and registers the canon), copy the source canon's mutable files and transcript ancestry through the fork boundary, set branch guards and fork metadata, and verify routing before selecting it. Never route two canons to one capture root.
- **Promote primary:** changes only `branch_registry.yaml:primary`; nothing is merged, renamed, copied or deleted.

---

## 14. Non-canon mode

`/noncanon` is a sandbox. Its events never become persistent canon, never update state/ledger/domain files and never leak into character knowledge. Leaving it imports nothing unless the owner explicitly asks.

---

## 15. Handoff and audit

A full handoff runs `[[sync]]`, verifies the exact scene endpoint, then reports checkpoint/sync IDs and unresolved PENDING or provenance items. An audit or changelog is read-only unless maintenance is requested, and never invents missing evidence.

---

## 16. Failure rule

Never claim a capture, checkpoint, sync or canon operation succeeded unless the resulting files and commit were re-read and verified. Failed or ambiguous items stay PENDING or uncaptured. If live access is unavailable, do not resume persistent roleplay.

---

## Fact-specific dialogue continuity gate (mandatory)

A completed startup or `[[refresh]]` is a source snapshot, not proof that a particular fact was verified. Before an established character speaks on a shared experience, preference, identity, relationship, opinion or callback, check the exact fact in the pinned canon. Then review the drafted reply for rediscovery questions, borrowed preferences, false first meetings, caricature, knowledge leakage and invented prior opinions, and revise failures. When retrieval is partial, say so: distinguish fetched files from inspected facts.
