import { sceneContext } from './scene.mjs';
import { continuityLookup } from './search.mjs';
import { advanceTranscript } from './advance.mjs';
import { captureVisibleTail } from './capture.mjs';
import { prepareCheckpoint, saveCheckpoint } from './checkpoint.mjs';
import { validateDraft } from './draft.mjs';
import { getKnowledgeContext } from './knowledge.mjs';
import { listPlotPoints, updatePlotPoints, PP_TYPES, PP_STATUSES } from './plotpoints.mjs';
import { saveChapter } from './chapters.mjs';
import { prepareSync, saveSync, syncStatus } from './sync.mjs';
import { readTranscript } from './transcripts.mjs';
import { saveSceneIndex } from './sceneindex.mjs';

export const canon = { type: 'string', maxLength: 32, pattern: '^[A-Za-z0-9_-]+$', description: 'Registered canon ID, or omit to use the live registry primary.' };
const pinned_sha = { type: 'string', pattern: '^[a-f0-9]{40}$', description: 'Optional commit from a previous get_scene_context; omit to ground at the latest head.' };
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };

export const tools = [
  {
    name: 'get_scene_context',
    description: 'Call before persistent roleplay. Reads the live canonical branch, resolves the canon from the registry, pins every read to one commit, and returns the saved scene, current state, the last saved messages (recent_transcript), the present characters\' bible and relationship lines (cast), open threads, coming appointments, PENDING ledger entries with their text, and provenance.',
    annotations: READ_ONLY,
    inputSchema: { type: 'object', properties: { canon, pinned_sha }, additionalProperties: false },
    run: sceneContext,
  },
  {
    name: 'continuity_lookup',
    description: 'Search the selected canon at the pinned commit for a name, fact or phrase, including other registered names of the same person or place. Uses the CI-built search index when present (every canon file and transcript), and scans files changed since it live. Returns cited line windows with authority tier and provenance; transcript hits come separately as transcript_evidence. `index` says how fresh the search was and lists anything not searched. A miss is not proof a fact is absent.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 2, maxLength: 500 }, canon, pinned_sha, limit: { type: 'integer', minimum: 1, maximum: 8 }, scope: { type: 'string', enum: ['canon', 'transcripts', 'all'], description: 'canon: canon files only; transcripts: session transcripts only; all (default): both, returned separately.' } },
      required: ['query'],
      additionalProperties: false,
    },
    run: continuityLookup,
  },
  {
    name: 'read_transcript',
    description: 'READ-ONLY. Returns the exact saved wording of one transcript, message by message: a live capture (CAP-…) or an imported transcript package (TX-…), at the pinned commit. Omit id to list the captures and packages that exist and the saved endpoint. An id with a message suffix (CAP-…#0042, as saved endpoints are written) returns that message. Use last: N for the end of a transcript (for example, to find an import or checkpoint boundary), or from/to for a range. Returns whole messages up to max_chars; when complete is false, call again with from: next_from. Use this, not continuity_lookup, whenever you need complete text rather than search excerpts. Transcripts are evidence of what was said, not canon.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        canon, pinned_sha,
        id: { type: 'string', maxLength: 80, pattern: '^(?:CAP|TX)-[A-Z0-9_]+-\\d{8}-\\d{3,6}(?:#\\d{1,6})?$', description: 'Capture or package ID, optionally with #message. Omit to list.' },
        from: { type: 'integer', minimum: 1, maximum: 1000000, description: 'First message number (1-based). Default 1.' },
        to: { type: 'integer', minimum: 1, maximum: 1000000, description: 'Last message number. Default: the end.' },
        last: { type: 'integer', minimum: 1, maximum: 1000, description: 'Return the final N messages instead of from/to.' },
        max_chars: { type: 'integer', minimum: 1000, maximum: 200000, description: 'Character budget for this reply (default 60000). At least one whole message is always returned.' },
      },
      additionalProperties: false,
    },
    run: readTranscript,
  },
  {
    name: 'capture_visible_tail',
    description: 'WRITE (off unless the server sets STORYWEAVE_CHECKPOINT_WRITES=enabled). Saves the exact visible chat tail as one new immutable CAP-* file on the canonical branch, after the owner asks for a transcript save or has opted in to automatic capture. Dry run by default: pass apply: true to commit. Never paraphrase or shorten: send every visible message complete and verbatim; a tail whose assistant replies were cut to single lines is refused with TAIL_TRUNCATED. If the chat is too long for one call, capture it in several consecutive calls rather than shortening it. Messages already captured are dropped by proven overlap; a repeated request_id returns ALREADY_CAPTURED.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        canon,
        visible_tail: {
          type: 'array', minItems: 1, maxItems: 200,
          items: { type: 'object', properties: { role: { type: 'string', enum: ['user', 'assistant'] }, text: { type: 'string', minLength: 1, maxLength: 500000 } }, required: ['role', 'text'], additionalProperties: false },
        },
        scene: { type: 'string', maxLength: 80, description: 'A few words naming the scene, for the commit title.' },
        request_id: { type: 'string', pattern: '^[A-Za-z0-9._:-]{8,64}$', description: 'Optional. A fresh ID per save attempt (e.g. a timestamp); reuse it when retrying after an unknown outcome, so a capture that already landed is reported as ALREADY_CAPTURED instead of saved twice.' },
        apply: { type: 'boolean', description: 'false (default): plan only. true: commit the capture.' },
        owner_confirmed_short_replies: { type: 'boolean', description: 'Only when the owner has confirmed the assistant replies really were single short lines: skips the TAIL_TRUNCATED check. Never set it to get past the check yourself.' },
      },
      required: ['visible_tail'],
      additionalProperties: false,
    },
    run: captureVisibleTail,
  },
  {
    name: 'get_sync_status',
    description: 'READ-ONLY. What is waiting to reach long-term canon: open (PENDING/PARTIAL) ledger entries oldest first with age and targets, captures after the saved endpoint, transcript packages without a scene index (next_packages_to_index, oldest first), and search-index freshness. attention is true past the thresholds (default 5 open entries or 10 captures).',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        canon, pinned_sha,
        pending_threshold: { type: 'integer', minimum: 1, maximum: 1000 },
        capture_threshold: { type: 'integer', minimum: 1, maximum: 1000 },
      },
      additionalProperties: false,
    },
    run: syncStatus,
  },
  {
    name: 'save_scene_index',
    description: 'WRITE (off unless the server sets STORYWEAVE_CHECKPOINT_WRITES=enabled), when the owner asks to index transcripts. Saves the scene index of one transcript package (TX-…): what happens in each scene, who is there and which messages hold it, so a moment can be found by meaning. Read the whole package with read_transcript first. Scenes must cover every message once, in order, with no gaps; out-of-character stretches are scenes too. Marks the package done in the same commit. Dry run by default: pass apply: true to commit.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        canon,
        id: { type: 'string', maxLength: 80, pattern: '^TX-[A-Z0-9_]+-\\d{8}-\\d{3,}$', description: 'The package ID, e.g. from next_packages_to_index.' },
        scenes: {
          type: 'array', minItems: 1, maxItems: 80,
          items: {
            type: 'object',
            properties: {
              from: { type: 'integer', minimum: 1, maximum: 1000000, description: 'First message number.' },
              to: { type: 'integer', minimum: 1, maximum: 1000000, description: 'Last message number.' },
              title: { type: 'string', minLength: 1, maxLength: 120 },
              when: { type: 'string', minLength: 1, maxLength: 120, description: 'Story date and time as stated; "not stated" when it is not.' },
              where: { type: 'string', minLength: 1, maxLength: 160 },
              who: { type: 'array', maxItems: 40, items: { type: 'string', minLength: 1, maxLength: 80 }, description: 'Characters taking part, by registered name.' },
              topics: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 80 }, description: 'Words someone would search for, including ones the text does not use.' },
              summary: { type: 'string', minLength: 1, maxLength: 1200, description: 'What happens, only as the messages show it. No inference about motives or knowledge.' },
            },
            required: ['from', 'to', 'title', 'when', 'where', 'who', 'topics', 'summary'],
            additionalProperties: false,
          },
        },
        replace: { type: 'boolean', description: 'true: correct an existing, different scene index.' },
        apply: { type: 'boolean', description: 'false (default): check only. true: commit.' },
      },
      required: ['id', 'scenes'],
      additionalProperties: false,
    },
    run: saveSceneIndex,
  },
  {
    name: 'prepare_sync',
    description: 'READ-ONLY preparation of a sync (writes must be enabled on the server), only when the owner asked to sync. Takes whole open ledger entries, oldest first, and exact find/replace edits to long-term authority files (numbered canon files other than 00/11, and character_sheets/), each edit naming the entries it carries out. Checks that every target of a MERGED entry is edited or confirmed already_present, relabels the entries MERGED or PARTIAL, appends the sync record and sets the state\'s sync lines. Returns a review and a signed plan_token; nothing is written.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        canon,
        title: { type: 'string', minLength: 1, maxLength: 120, description: 'A few words summarising the sync, for the ledger and commit title.' },
        entries: {
          type: 'array', minItems: 1, maxItems: 50,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^[A-Za-z0-9_.-]{3,80}$', description: 'A ledger entry ID (the first word of its heading).' },
              status: { type: 'string', enum: ['MERGED', 'PARTIAL'] },
              remaining: { type: 'string', maxLength: 500, description: 'Required for PARTIAL: the deltas of this entry still unmerged.' },
              already_present: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 200 }, description: 'Targets re-read and found to hold the fact already.' },
            },
            required: ['id', 'status'],
            additionalProperties: false,
          },
        },
        edits: {
          type: 'array', maxItems: 80,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', minLength: 1, maxLength: 200, description: 'Canon-relative (03_Relationship_Map.md, character_sheets/ada.md) or repository path.' },
              find: { type: 'string', maxLength: 20000, description: 'Exact text occurring once in the file. Omit with create.' },
              replace: { type: 'string', maxLength: 60000 },
              create: { type: 'boolean', description: 'true: add a new file whose whole text is replace.' },
              entries: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string' }, description: 'The entry IDs this edit carries out.' },
            },
            required: ['path', 'replace', 'entries'],
            additionalProperties: false,
          },
        },
        state_edits: {
          type: 'array', maxItems: 30,
          items: { type: 'object', properties: { find: { type: 'string', minLength: 1, maxLength: 20000 }, replace: { type: 'string', maxLength: 20000 } }, required: ['find', 'replace'], additionalProperties: false },
          description: 'Optional state changes (scene, time). The sync lines are set by the server.',
        },
      },
      required: ['title', 'entries', 'edits'],
      additionalProperties: false,
    },
    run: prepareSync,
  },
  {
    name: 'save_sync',
    description: 'WRITE: commit a reviewed prepare_sync plan, only when the owner explicitly asked to sync. One atomic commit of every target, the ledger and the state, non-force, then every file is re-read. Report success only for status SAVED with verified: true.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { plan_token: { type: 'string', minLength: 20, maxLength: 1000000, description: 'The unchanged plan_token from prepare_sync. Do not show it to the user.' } },
      required: ['plan_token'],
      additionalProperties: false,
    },
    run: saveSync,
  },
  {
    name: 'prepare_checkpoint',
    description: 'READ-ONLY preparation of a checkpoint after capture_visible_tail has been committed (writes must be enabled on the server). Proposes exact before/after replacements in the canon\'s 00_CURRENT_STATE.md and one PENDING ledger entry, checks them (new checkpoint ID, saved endpoint naming the latest capture, Scene IDs block, protected lines) and returns a signed plan_token. New places or characters can be registered in the same checkpoint with registry_additions. Nothing is written.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        canon,
        capture_id: { type: 'string', pattern: '^CAP-[A-Z0-9_]+-\\d{8}-\\d{6}$', description: 'The newest committed capture, from capture_visible_tail.' },
        scene: { type: 'string', minLength: 1, maxLength: 80, description: 'A few words naming the scene, for the commit title.' },
        state_edits: {
          type: 'array', minItems: 1, maxItems: 30,
          items: { type: 'object', properties: { find: { type: 'string', minLength: 1, maxLength: 20000 }, replace: { type: 'string', maxLength: 20000 } }, required: ['find', 'replace'], additionalProperties: false },
        },
        entry: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 120 },
            summary: { type: 'string', minLength: 1, maxLength: 2000 },
            changes: { type: 'array', maxItems: 30, items: { type: 'string', minLength: 1, maxLength: 500 } },
            uncertainties: { type: 'array', maxItems: 30, items: { type: 'string', minLength: 1, maxLength: 500 } },
            targets: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 200 } },
          },
          required: ['title', 'summary'],
          additionalProperties: false,
        },
        registry_additions: {
          type: 'object',
          description: 'Optional. New places and characters the conversation established that the registry lacks (prepare refuses an unregistered Location or Present name with SCENE_UNRESOLVED). Append-only: existing entries are never changed. Committed with the checkpoint, together with the regenerated registry.json and LOCATION_LOOKUP.md. Add only what canon established; show each addition to the owner in the review.',
          properties: {
            locations: {
              type: 'array', maxItems: 20,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 100, description: 'The name the state\'s Location line uses.' },
                  aliases: { type: 'array', maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 100 } },
                  id: { type: 'string', pattern: '^LOC-[a-z0-9][a-z0-9-]*$', maxLength: 80, description: 'Optional; default LOC-<name as lower-case words>.' },
                  parent: { type: ['string', 'null'], pattern: '^LOC-[a-z0-9][a-z0-9-]*$', description: 'The containing location: a registered ID or one added earlier in this list.' },
                  kind: { type: 'string', pattern: '^[a-z][a-z0-9 -]{0,39}$', description: 'Default place. E.g. planet, city, building, area, room, ship.' },
                  status: { type: 'string', enum: ['established', 'design', 'inferred', 'unstated'], description: 'Default established.' },
                  source: { type: 'string', minLength: 1, maxLength: 200, description: 'Default "Checkpoint <id>".' },
                  note: { type: 'string', maxLength: 300 },
                },
                required: ['name'],
                additionalProperties: false,
              },
            },
            characters: {
              type: 'array', maxItems: 20,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 100, description: 'The name the state\'s Present line uses.' },
                  aliases: { type: 'array', maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 100 } },
                  id: { type: 'string', pattern: '^CHR-[a-z0-9][a-z0-9-]*$', maxLength: 80, description: 'Optional; default CHR-<name as lower-case words>.' },
                  sheet: { type: ['string', 'null'], maxLength: 200, description: 'Optional existing file in the canon directory, e.g. 01_Character_Bible.md.' },
                },
                required: ['name'],
                additionalProperties: false,
              },
            },
          },
          additionalProperties: false,
        },
      },
      required: ['capture_id', 'scene', 'state_edits', 'entry'],
      additionalProperties: false,
    },
    run: prepareCheckpoint,
  },
  {
    name: 'save_checkpoint',
    description: 'WRITE: commit a reviewed prepare_checkpoint plan, only when the owner explicitly asked to checkpoint/save. One atomic commit (state, ledger, any registry additions and the generated registry files) with a non-force branch update, then every file is re-read at the new commit. Report success only for status SAVED with verified: true.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { plan_token: { type: 'string', minLength: 20, maxLength: 1000000, description: 'The unchanged plan_token from prepare_checkpoint. Do not show it to the user.' } },
      required: ['plan_token'],
      additionalProperties: false,
    },
    run: saveCheckpoint,
  },
  {
    name: 'get_knowledge_context',
    description: 'Who knows what, from explicit canon statements only ("X knows / does not know S.", "X witnessed / was told / remembers S.", "Only A and B witnessed S."). Defaults to the characters on the saved scene\'s Present line. Returns cited facts and conflicts. Absence of a statement is not proof a character does not know something.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        canon, pinned_sha,
        characters: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 80 }, description: 'Registry names or aliases; omit for the characters present in the saved scene.' },
        topic: { type: 'string', maxLength: 200, description: 'Only statements sharing words with this topic.' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    run: getKnowledgeContext,
  },
  {
    name: 'validate_draft',
    description: 'Bounded, rule-based review of a drafted reply BEFORE you present it: voice rules (config/voice.yaml), alias leaks, speaking for the owner\'s characters (config/knowledge.yaml player_characters), and repeats of statements a present character is recorded as not knowing. Returns BLOCK (revise), REVIEW (use judgment) or PASS_BOUNDED. It does not read prose for meaning and is not approval.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: {
        canon, pinned_sha,
        draft: { type: 'string', minLength: 1, maxLength: 40000 },
        recent_context: { type: 'string', maxLength: 40000, description: 'Recent visible messages, so alias scenes and speakers are recognised.' },
        characters: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 80 }, description: 'Characters whose knowledge to check; default is the saved scene\'s Present line.' },
      },
      required: ['draft'],
      additionalProperties: false,
    },
    run: validateDraft,
  },
  {
    name: 'advance_transcript',
    description: 'Per-reply cadence gate for automatic transcript capture, once before each persistent roleplay reply when the owner has opted in. Supply the exact visible tail since this chat\'s last verified save (starting with its last two captured messages) ending with the current user turn. Every non-control user turn counts once; all visible UTF-8 bytes count toward the size threshold. Below threshold nothing is read or written (WAITING). When due it saves the tail through capture_visible_tail (needs writes enabled) and returns CAPTURED only after the committed bytes were re-read. It cannot watch the chat: if you do not call it, nothing is counted.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        canon,
        visible_tail: {
          type: 'array', minItems: 1, maxItems: 200,
          items: { type: 'object', properties: { role: { type: 'string', enum: ['user', 'assistant'] }, text: { type: 'string', minLength: 1, maxLength: 500000 } }, required: ['role', 'text'], additionalProperties: false },
        },
        enabled: { type: 'boolean', description: 'false while automatic capture is paused in this chat.' },
        active_rp: { type: 'boolean', description: 'true only during active persistent roleplay, not setup, testing or a noncanon sandbox.' },
        exchange_threshold: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 8.' },
        size_threshold_kb: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 20 (1 KB = 1,000 bytes).' },
        retry_blocked: { type: 'boolean', description: 'true after a failed or unverified capture: counts are returned but no write is attempted.' },
        scene: { type: 'string', maxLength: 80 },
        request_id: { type: 'string', pattern: '^[A-Za-z0-9._:-]{8,64}$', description: 'Optional. A fresh ID per save attempt (e.g. a timestamp); reuse it when retrying after an unknown outcome, so a capture that already landed is reported as ALREADY_CAPTURED instead of saved twice.' },
      },
      required: ['visible_tail', 'enabled', 'active_rp'],
      additionalProperties: false,
    },
    run: advanceTranscript,
  },
  {
    name: 'list_plot_points',
    description: 'Guided story mode only. Lists the canon\'s plot points (13_PLOT_POINTS.md) at the pinned commit, optionally filtered by status or type, with the current chapter number and the plot points that are due now.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      properties: { canon, pinned_sha, status: { type: 'string', enum: PP_STATUSES }, type: { type: 'string', enum: PP_TYPES } },
      additionalProperties: false,
    },
    run: listPlotPoints,
  },
  {
    name: 'update_plot_points',
    description: 'WRITE, guided story mode only (off unless the server sets STORYWEAVE_CHECKPOINT_WRITES=enabled). Adds plot points or updates the status, type, target or note of open ones in 13_PLOT_POINTS.md (created if absent). Dry run by default: pass apply: true to commit as one atomic, re-read-verified commit.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        canon,
        ops: {
          type: 'array', minItems: 1, maxItems: 20,
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['add', 'update'] },
              id: { type: 'string', pattern: '^PP-\\d{3,}$', description: 'update: the plot point ID.' },
              title: { type: 'string', minLength: 1, maxLength: 200, description: 'add: short title.' },
              type: { type: 'string', enum: PP_TYPES },
              status: { type: 'string', enum: PP_STATUSES, description: 'update only.' },
              target: { type: ['integer', 'null'], minimum: 0, maximum: 100000, description: 'Chapter number the point is due by; null means unscheduled.' },
              involves: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 80 }, description: 'add only.' },
              note: { type: 'string', maxLength: 1000 },
            },
            required: ['op'],
            additionalProperties: false,
          },
        },
        apply: { type: 'boolean', description: 'false (default): plan only. true: commit the change.' },
      },
      required: ['ops'],
      additionalProperties: false,
    },
    run: updatePlotPoints,
  },
  {
    name: 'save_chapter',
    description: 'WRITE, guided story mode only (off unless the server sets STORYWEAVE_CHECKPOINT_WRITES=enabled). Saves a finished chapter\'s final prose as <canon>/<chapter_dir>/NN_<slug>.md with front matter, appends a SAVED ledger entry, and marks plot_points_resolved RESOLVED, all in one atomic, re-read-verified commit. Saved chapters are immutable: revise: true writes a new NN_<slug>.rK.md revision. Text must not contain a line that is only "---" or starts with "## ". Dry run by default: pass apply: true to commit.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        canon,
        number: { type: 'integer', minimum: 1, maximum: 100000, description: 'Chapter number; omit for the current (next unsaved) chapter.' },
        title: { type: 'string', minLength: 1, maxLength: 200 },
        text: { type: 'string', minLength: 1, maxLength: 200000, description: 'The chapter\'s final prose, verbatim.' },
        pov: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 80 }, description: 'POV characters; omit for story.yaml guided.pov.' },
        plot_points_advanced: { type: 'array', maxItems: 50, items: { type: 'string', pattern: '^PP-\\d{3,}$' } },
        plot_points_resolved: { type: 'array', maxItems: 50, items: { type: 'string', pattern: '^PP-\\d{3,}$' }, description: 'Set to RESOLVED in the same commit.' },
        revise: { type: 'boolean', description: 'true: save a new revision of an already saved chapter.' },
        apply: { type: 'boolean', description: 'false (default): plan only. true: commit the chapter.' },
      },
      required: ['title', 'text'],
      additionalProperties: false,
    },
    run: saveChapter,
  },
];
