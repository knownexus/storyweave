// What a new session needs besides the state file: the last things said, who is in the room,
// what is still open and what is coming up, and the text of entries canon has not absorbed yet.
// Every part is bounded and optional: a part that cannot be read is named in `warnings`, and
// grounding still succeeds on the state file.
import { parseRegistryList } from './registry-yaml.mjs';
import { capturesAfter, openEntries, parseLedger } from './sync.mjs';
import { tailTranscript } from './transcripts.mjs';

export const LIMITS = { messages: 16, transcript: 16_000, message: 4_000, profile: 2_500, developments: 2_000, relationships: 4_000, threads: 6_000, upcoming: 3_000, pending: 8_000 };

const TITLE = /^(?:(?:Grand )?Master|Knight|Padawan|Initiate|Archivist|Administrator|Technician)\s+/;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const head = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);
const tail = (text, max) => (text.length > max ? `…${text.slice(-max)}` : text);

/** Lines from the start of `lines` that fit in `max` characters, and how many were left out. */
function fit(lines, max) {
  const kept = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > max) break;
    kept.push(line);
    used += line.length + 1;
  }
  return { text: kept.join('\n'), omitted: lines.length - kept.length };
}

/**
 * A test per present character for "is this text about them". The name without its title counts
 * too, unless another registered character answers to it (a first name two people share).
 */
function matchers(characters, ids) {
  const taken = (term, id) => characters.some((c) => c.id !== id && [c.name, ...(c.aliases ?? [])].includes(term));
  return ids.map((id) => characters.find((c) => c.id === id)).filter(Boolean).map((c) => {
    const terms = [c.name, ...(c.aliases ?? [])];
    for (const term of [...terms]) {
      const bare = term.replace(TITLE, '');
      if (bare !== term && !taken(bare, c.id)) terms.push(bare);
    }
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...new Set(terms)].map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'u');
    return { id: c.id, name: c.name, test: (text) => re.test(text) };
  });
}

/** Level-two sections of a Markdown file: heading line and the text under it. */
const sections = (text) => text.split(/^(?=## )/m).filter((s) => s.startsWith('## ')).map((s) => {
  const nl = s.indexOf('\n');
  return { heading: s.slice(3, nl < 0 ? s.length : nl).trim(), body: nl < 0 ? '' : s.slice(nl + 1).trim() };
});

/** Each present character's own bible section, plus the newest dated development lines about them. */
function profiles(bible, present) {
  const all = sections(bible);
  return present.map((p) => {
    const own = all.filter((s) => s.heading === p.id || s.heading.startsWith(`${p.id} `));
    const developments = all
      .filter((s) => /^Developments/i.test(s.heading))
      .flatMap((s) => s.body.split('\n'))
      .filter((line) => line.startsWith('- **') && p.test(line.slice(0, line.indexOf('**', 4) + 2)));
    return {
      id: p.id,
      name: p.name,
      profile: head(own.map((s) => s.body).join('\n\n'), LIMITS.profile) || null,
      developments: tail(developments.join('\n'), LIMITS.developments) || null,
    };
  });
}

/** Table rows that name at least two of the people present, newest last. */
function relationships(map, present) {
  const rows = map.split('\n').filter((line) => line.startsWith('|') && present.filter((p) => p.test(line)).length >= 2);
  return tail(rows.join('\n'), LIMITS.relationships) || null;
}

/** Open items, newest first, with the latest dated update section ahead of older ones. */
function openThreads(text) {
  const all = sections(text);
  const latest = all.filter((s) => /updates/i.test(s.heading)).at(-1);
  const lines = latest ? [`## ${latest.heading}`, ...latest.body.split('\n').filter((l) => l && !/\((?:DONE|RESOLVED)\b/.test(l))] : [];
  for (const s of [...all].reverse()) {
    if (s === latest) continue;
    if (/\*\*Status:\*\*\s*(?:OPEN|STALLED)/.test(s.body)) lines.push(`## ${s.heading}`, s.body);
    else lines.push(...s.body.split('\n').filter((l) => /\(OPEN\)/.test(l)));
  }
  return lines.length ? fit(lines, LIMITS.threads) : null;
}

function upcoming(agenda) {
  const section = sections(agenda).find((s) => /^Coming up/i.test(s.heading));
  return section ? fit(section.body.split('\n'), LIMITS.upcoming) : null;
}

/** The last messages of the newest saved story: a capture after the saved endpoint, else the endpoint. */
async function recentMessages(snapshot, canon, endpoint) {
  if (!endpoint) return null;
  const [id, number] = endpoint.split('#');
  const newer = capturesAfter(await snapshot.tree(), canon, endpoint);
  const use = newer?.count ? { id: newer.latest, upto: undefined } : { id, upto: number ? Number(number) : undefined };
  return tailTranscript(snapshot, canon, use.id, { upto: use.upto, count: LIMITS.messages, max: LIMITS.transcript, each: LIMITS.message });
}

/** Full text of the ledger entries not yet in canon, newest kept when they do not all fit. */
export function pendingText(ledger) {
  const entries = parseLedger(ledger);
  let room = LIMITS.pending;
  return openEntries(entries).reverse().map((e) => {
    const next = entries[entries.indexOf(e) + 1]?.start ?? ledger.length;
    const text = head(ledger.slice(e.start, next).trim(), Math.max(room, 0));
    room -= text.length;
    return { id: e.id, text };
  }).reverse();
}

export async function sceneBriefing(snapshot, canon, { endpoint, presentIds, ledgerText }) {
  const base = canon.path;
  const warnings = [];
  const part = async (name, work) => {
    try {
      return await work();
    } catch (e) {
      warnings.push(`${name} could not be loaded (${e.code ?? 'ERROR'}).`);
      return null;
    }
  };
  const file = async (name) => (await snapshot.optional(`${base}/${name}`))?.text ?? null;

  const recent_transcript = await part('recent_transcript', () => recentMessages(snapshot, canon, endpoint));
  const cast = await part('cast', async () => {
    const registry = await file('registry/characters.yaml');
    if (!registry || !presentIds?.length) return null;
    const present = matchers(parseRegistryList(registry, 'characters', `${base}/registry/characters.yaml`), presentIds);
    const [bible, map] = [await file('01_Character_Bible.md'), await file('03_Relationship_Map.md')];
    return { characters: bible ? profiles(bible, present) : [], relationships: map ? relationships(map, present) : null };
  });
  const open_threads = await part('open_threads', async () => {
    const text = await file('05_Open_Threads_and_Unfinished_Business.md');
    return text ? openThreads(text) : null;
  });
  const coming_up = await part('coming_up', async () => {
    const text = await file('17_Agenda_and_Permissions.md');
    return text ? upcoming(text) : null;
  });
  const pending = await part('pending_entries', () => pendingText(ledgerText));

  return { recent_transcript, cast, open_threads, coming_up, pending_entries: pending ?? [], ...(warnings.length ? { briefing_warnings: warnings } : {}) };
}
