import { loadMode } from './mode.mjs';
import { openCanon } from './open.mjs';
import { chapterDirPath, listChapters, currentChapter, lastChapter } from './chapters.mjs';
import { loadPlotPoints, duePlotPoints } from './plotpoints.mjs';
import { backlogSummary } from './sync.mjs';
import { sceneBriefing } from './briefing.mjs';

const field = (text, re) => re.exec(text)?.[1]?.trim() ?? null;

/** Pull the resume fields out of a canon's 00_CURRENT_STATE.md (same lines scene_registry.py reads). */
export function parseState(text) {
  const endpoint = /^\*\*Saved endpoint:\*\* `([^`]+)` msg (\d+)/m.exec(text);
  const location = field(text, /^\*\*Location:\*\* (.+)$/m);
  return {
    checkpoint: field(text, /^\*\*Current checkpoint:\*\* `([^`]+)`/m),
    last_sync: field(text, /^\*\*Last complete safe-canon sync:\*\* `([^`]+)`/m),
    saved_endpoint: endpoint ? `${endpoint[1]}#${endpoint[2]}` : null,
    time: field(text, /^\*\*Time:\*\* (.+)$/m),
    location: location ? location.split(/\.\s|\.$/)[0].trim() : null,
    present: field(text, /^\*\*Present:\*\* (.+)$/m)?.replace(/\.$/, '') ?? null,
  };
}

/** Ledger entries whose heading is followed by a PENDING status line. */
export function pendingEntries(ledgerText) {
  const out = [];
  for (const m of ledgerText.matchAll(/^## (.+)\n\*\*Status:\*\*\s*(.+)$/gm)) {
    if (/PENDING|PARTIAL/i.test(m[2])) out.push({ heading: m[1].trim(), status: m[2].trim() });
  }
  return out;
}

export { openCanon };

const TEXT_LIMIT = 24_000;

export async function sceneContext(config, fetcher, args) {
  const { snapshot, registry, canon } = await openCanon(config, fetcher, args);
  const base = canon.path;
  const [state, ledger, rules] = await Promise.all([
    snapshot.read(`${base}/00_CURRENT_STATE.md`),
    snapshot.read(`${base}/11_LIVE_SESSION_LEDGER.md`),
    snapshot.read(`${base}/07_Rules_and_System_Mechanics.md`),
  ]);
  const invariants = await snapshot.optional(`${base}/07a_Communication_and_Knowledge_Invariants.md`);
  const bundle = await snapshot.optional(`${base}/registry/registry.json`);
  let scene_ids = null;
  if (bundle) {
    try {
      scene_ids = JSON.parse(bundle.text).scene ?? null;
    } catch {
      scene_ids = null;
    }
  }
  const pending = pendingEntries(ledger.text);
  const { mode, guided, warnings } = await loadMode(snapshot);
  let extra = {};
  if (mode === 'guided') {
    const chapters = await listChapters(snapshot, chapterDirPath(canon, guided));
    const current = currentChapter(chapters);
    const points = await loadPlotPoints(snapshot, canon);
    extra = { current_chapter: current, plot_points_due: duePlotPoints(points, current), last_chapter: lastChapter(chapters) };
  }
  const parsed = parseState(state.text);
  const { pending_entries, ...briefing } = await sceneBriefing(snapshot, canon, {
    endpoint: parsed.saved_endpoint,
    presentIds: scene_ids?.present,
    ledgerText: ledger.text,
  });
  const entryText = new Map(pending_entries.map((e) => [e.id, e.text]));
  return {
    status: 'OK',
    mode,
    guided,
    canon: canon.id,
    registered_canons: Object.keys(registry.branches),
    grounding_sha: snapshot.sha,
    scene: parsed,
    scene_ids,
    current_state: state.text.slice(0, TEXT_LIMIT),
    current_state_truncated: state.text.length > TEXT_LIMIT,
    pending_ledger_entries: pending.map((e) => ({ ...e, text: entryText.get(e.heading.split(' ')[0]) ?? null })),
    ...briefing,
    backlog: await backlogSummary(snapshot, canon, state.text, ledger.text),
    on_demand: [rules.path, invariants?.path].filter(Boolean),
    provenance: snapshot.provenance(),
    pin_hint: 'Reuse grounding_sha as pinned_sha for the rest of this scene; omit it to re-ground at the latest head.',
    ...(warnings.length ? { warnings } : {}),
    ...extra,
  };
}
