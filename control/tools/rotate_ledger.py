#!/usr/bin/env python3
"""Rotate a canon's live ledger (and the current state's rotation note) under 00b §12.

The startup core set (story.yaml ``startup:``, via control/tools/startup_check.py) has a hard
budget of 150 KiB in scripts/validate_storyweave.py. This tool keeps it under ROTATE_AT
bytes without judgment calls:

* the whole live ledger is copied **verbatim** (same bytes, so the same Git blob) to
  ``<canon>/ledger_archive/11_LIVE_SESSION_LEDGER_THROUGH_<last entry ID>.md``;
* the live ledger keeps everything except closed entries: a ``## <ID> — …`` entry is
  closed when its ``**Status:**`` starts with MERGED, COMPLETE, SUPERSEDED, RESOLVED or
  HISTORICAL. Open or unlabelled entries stay, and so do the entries for the state's
  current checkpoint and latest sync and the newest checkpoint and sync entries.
  ``## Rotated records …`` pointer lists left by earlier hand rotations also move out;
* the rotation note and the archive lines of "Durable prior boundary" are replaced by a
  single pointer to the new archive, whose own note and boundary list hold the earlier
  chain. Nothing else is reworded;
* when the current state's ``**Rotation note:**`` names more than one archive, the state
  is copied verbatim to ``state_archive/`` and the note collapses to one pointer.

Dry run by default; ``--apply`` writes. ``--check`` only reports sizes. Exit status 0
unless the files cannot be parsed or a rotation would break a validator invariant.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import importlib.util
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
BUDGET = 150 * 1024
ROTATE_AT = 135 * 1024
MIN_SAVING = 1_500
LEDGER = '11_LIVE_SESSION_LEDGER.md'
STATE = '00_CURRENT_STATE.md'
CLOSED = {'MERGED', 'COMPLETE', 'COMPLETED', 'SUPERSEDED', 'RESOLVED', 'HISTORICAL'}
ENTRY = re.compile(r'^## ([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{8}-\d{3})\b')
SECTION = re.compile(r'^## ', re.M)
ROTATED_RECORDS = re.compile(r'^## Rotated records\b')
ARCHIVE_REF = re.compile(r'(?:ledger|state)_archive/')

spec = importlib.util.spec_from_file_location('startup_check', Path(__file__).with_name('startup_check.py'))
startup_check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(startup_check)


class RotationError(Exception):
    pass


def git_blob(data: bytes) -> str:
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def load_canons(root: Path) -> dict[str, dict]:
    text = (root / 'control/branch_registry.yaml').read_text(encoding='utf-8')
    block = re.search(r'^branches:\s*\n(.*?)(?=^\S|\Z)', text, re.M | re.S).group(1)
    starts = list(re.finditer(r'^  ([A-Z0-9_-]+):\s*$', block, re.M))
    canons = {}
    for i, m in enumerate(starts):
        part = block[m.end():starts[i + 1].start() if i + 1 < len(starts) else len(block)]
        path = re.search(r'^    path:\s*(\S+)\s*$', part, re.M)
        status = re.search(r'^    status:\s*(\S+)\s*$', part, re.M)
        if path:
            canons[m.group(1)] = {'path': path.group(1), 'status': status.group(1) if status else None}
    return canons


def startup_config(root: Path) -> dict:
    story = root / 'story.yaml'
    if not story.is_file():
        return startup_check.DEFAULTS
    return startup_check.load_config(story.read_text(encoding='utf-8'))


def core_size(root: Path, canon: str, path: str, overrides: dict[str, bytes] | None = None) -> int:
    overrides = overrides or {}
    total = 0
    for rel in startup_check.required_paths(canon, path, startup_config(root)):
        if rel in overrides:
            total += len(overrides[rel])
        elif (root / rel).is_file():
            total += (root / rel).stat().st_size
    return total


# Ledger ---------------------------------------------------------------------

def sections(text: str) -> list[str]:
    """Split at top-level ``## `` headings; the first part is the preamble."""
    cuts = [m.start() for m in SECTION.finditer(text)]
    bounds = [0] + cuts + [len(text)]
    return [text[a:b] for a, b in zip(bounds, bounds[1:]) if b > a]


def status_word(section: str) -> str | None:
    m = re.search(r'^\*\*Status:\*\*\s*(.+)$', section, re.M)
    if not m:
        return None
    word = re.match(r'[`*_\s]*([A-Za-z-]+)', m.group(1))
    return word.group(1).upper() if word else None


def state_ids(state: str) -> set[str]:
    ids = set()
    for label in ('Current checkpoint', 'Latest sync attempt', 'Last complete safe-canon sync'):
        m = re.search(r'^\*\*' + label + r':\*\*\s*`([A-Z0-9-]+)`', state, re.M)
        if m:
            ids.add(m.group(1))
    return ids


def archive_name(directory: Path, stem: str, through: str, data: bytes) -> tuple[Path, bool]:
    """Archive path for ``data``; reuse an identical existing file, never overwrite a different one."""
    for n in range(1, 50):
        suffix = '' if n == 1 else f'_r{n}'
        path = directory / f'{stem}_THROUGH_{through}{suffix}.md'
        if not path.exists():
            return path, False
        if path.read_bytes() == data:
            return path, True
    raise RotationError(f'too many archives named {stem}_THROUGH_{through}')


def plan_ledger(ledger: str, state: str) -> tuple[str, list[str], str]:
    """Return (new ledger text without pointers yet, archived entry IDs, newest entry ID)."""
    parts = sections(ledger)
    entries = [(i, ENTRY.match(p).group(1)) for i, p in enumerate(parts) if ENTRY.match(p)]
    if not entries:
        raise RotationError('the ledger has no "## <ID> — …" entries')
    keep_ids = state_ids(state)
    for kind in ('-CP-', '-SYNC-'):
        newest = [eid for _, eid in entries if kind in eid]
        if newest:
            keep_ids.add(newest[-1])
    dropped, kept = [], []
    for i, part in enumerate(parts):
        m = ENTRY.match(part)
        if m and m.group(1) not in keep_ids and status_word(part) in CLOSED:
            dropped.append(m.group(1))
        elif ROTATED_RECORDS.match(part):
            # Pointer lists left by earlier hand rotations: the verbatim archive keeps them.
            dropped.append(part.split('\n', 1)[0][3:60])
        else:
            kept.append(part)
    return ''.join(kept), dropped, entries[-1][1]


def with_pointers(text: str, archive_rel: str, blob: str, through: str, today: str) -> str:
    note = (f'**Ledger rotation note (latest, {today}, through `{through}`):** the exact live ledger was '
            f'archived **verbatim** at `{archive_rel}` (Git blob `{blob}`) by `control/tools/rotate_ledger.py`. '
            'That archive holds every entry moved out of the live file, and its own rotation note and '
            '"Durable prior boundary" list every earlier archive. The live file keeps the metadata, open '
            'coverage repairs, every entry not labelled MERGED/COMPLETE/SUPERSEDED/RESOLVED/HISTORICAL, and the '
            'entries for the current checkpoint and latest sync.')
    if re.search(r'^\*\*Ledger rotation note\b.*$', text, re.M):
        text = re.sub(r'^\*\*Ledger rotation note\b.*$', lambda _: note, text, count=1, flags=re.M)
    else:
        first = SECTION.search(text)
        at = first.start() if first else len(text)
        text = text[:at] + note + '\n\n' + text[at:]
    pointer = (f'- **Verbatim ledger through {through}:** `{archive_rel}` (Git blob `{blob}`); '
               'its "Durable prior boundary" lists every earlier ledger and state archive.')
    m = re.search(r'^## Durable prior boundary[^\n]*\n', text, re.M)
    if not m:
        return text
    end = SECTION.search(text, m.end())
    end = end.start() if end else len(text)
    body = text[m.end():end]
    lines = body.split('\n')
    kept, inserted = [], False
    for line in lines:
        if line.startswith('- ') and ARCHIVE_REF.search(line):
            if not inserted:
                kept.append(pointer)
                inserted = True
            continue
        kept.append(line)
    if not inserted:
        kept.insert(0, pointer)
    return text[:m.end()] + '\n'.join(kept) + text[end:]


# State ----------------------------------------------------------------------

def plan_state(state: str, archive_rel: str, blob: str, through: str) -> str | None:
    m = re.search(r'^\*\*Rotation note:\*\*.*$', state, re.M)
    if not m or len(set(re.findall(r'`(state_archive/[^`]+)`', m.group(0)))) <= 1:
        return None
    note = (f'**Rotation note:** the exact state before this rotation (through `{through}`) is `{archive_rel}` '
            f'(Git blob `{blob}`); its own rotation note lists every earlier state archive.')
    return state[:m.start()] + note + state[m.end():]


# Run ------------------------------------------------------------------------

def rotate(root: Path, canon: str, path: str, apply: bool, force: bool = False, today: str | None = None) -> list[str]:
    today = today or dt.date.today().strftime('%-d %b')
    base = root / path
    ledger_bytes, state_bytes = (base / LEDGER).read_bytes(), (base / STATE).read_bytes()
    ledger, state = ledger_bytes.decode('utf-8'), state_bytes.decode('utf-8')
    before = core_size(root, canon, path)
    report = [f'{canon}: startup core set {before:,} bytes (rotate at {ROTATE_AT:,}, budget {BUDGET:,})']
    if before <= ROTATE_AT and not force:
        return report

    body, dropped, newest = plan_ledger(ledger, state)
    writes: dict[str, bytes] = {}
    if dropped:
        archive, exists = archive_name(base / 'ledger_archive', '11_LIVE_SESSION_LEDGER', newest, ledger_bytes)
        archive_rel = archive.relative_to(base).as_posix()
        new_ledger = with_pointers(body, archive_rel, git_blob(ledger_bytes), newest, today)
        if not exists:
            writes[(base / archive_rel).relative_to(root).as_posix()] = ledger_bytes
        writes[f'{path}/{LEDGER}'] = new_ledger.encode('utf-8')

    latest_sync = re.search(r'^\*\*Latest sync attempt:\*\*\s*`([A-Z0-9-]+)`', state, re.M)
    through = latest_sync.group(1) if latest_sync else newest
    state_archive, state_exists = archive_name(base / 'state_archive', '00_CURRENT_STATE', through, state_bytes)
    state_rel = state_archive.relative_to(base).as_posix()
    new_state = plan_state(state, state_rel, git_blob(state_bytes), through)
    if new_state is not None:
        if not state_exists:
            writes[(base / state_rel).relative_to(root).as_posix()] = state_bytes
        writes[f'{path}/{STATE}'] = new_state.encode('utf-8')

    after = core_size(root, canon, path, writes)
    if before - after < MIN_SAVING:
        report.append(f'{canon}: nothing to rotate would save at least {MIN_SAVING:,} bytes '
                      f'(closed entries: {len(dropped)}). Label fully merged entries MERGED (00b §12) '
                      'or condense the current state.')
        return report

    final_ledger = writes.get(f'{path}/{LEDGER}', ledger_bytes).decode('utf-8')
    final_state = writes.get(f'{path}/{STATE}', state_bytes).decode('utf-8')
    for eid in state_ids(final_state):
        if eid not in final_ledger:
            raise RotationError(f'{eid} from the current state would no longer appear in the live ledger')
    if f'{canon} persistent canon only' not in final_ledger[:900]:
        raise RotationError('the branch guard would move out of the ledger header')

    report.append(f'{canon}: {"moved" if apply else "would move"} {len(dropped)} closed entries or pointer lists '
                  f'to the archive ({"; ".join(dropped) or "none"}); core set {before:,} -> {after:,} bytes')
    for rel in sorted(writes):
        report.append(f'  {"wrote" if apply else "would write"} {rel}')
        if apply:
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_bytes(writes[rel])
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--apply', action='store_true', help='write the rotation (default: dry run)')
    parser.add_argument('--check', action='store_true', help='only report startup sizes')
    parser.add_argument('--force', action='store_true', help='rotate even below the threshold')
    parser.add_argument('--canon', help='limit to one registered canon')
    parser.add_argument('--root', type=Path, default=ROOT)
    args = parser.parse_args()
    report = []
    try:
        for canon, info in load_canons(args.root).items():
            if (args.canon and canon != args.canon.upper()) or info['status'] == 'legacy_frozen':
                continue
            if args.check:
                report.append(f"{canon}: startup core set {core_size(args.root, canon, info['path']):,} bytes "
                              f'(rotate at {ROTATE_AT:,}, budget {BUDGET:,})')
            else:
                report += rotate(args.root, canon, info['path'], args.apply, args.force)
    except (RotationError, startup_check.StartupError, OSError, UnicodeDecodeError) as exc:
        print(f'FAIL: {exc}', file=sys.stderr)
        return 1
    print('\n'.join(report) if report else 'No live canons.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
