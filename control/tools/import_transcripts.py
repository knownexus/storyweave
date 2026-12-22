#!/usr/bin/env python3
"""Turn uploaded chat exports and rotated live spools into immutable transcript packages.

Two sources per registered canon:

* inbox exports: ``<canon-path>/transcripts/inbox/*.md`` (``**You**:`` / ``**ChatGPT**:``
  blocks). The raw upload is preserved under the canon's ``legacy_source_root``;
  only immediately repeated byte-identical message blocks are removed.
* sealed spools: every registry ``archive`` spool and every ``*.md`` spool in the
  registry ``spool_dir`` (README.md excepted) not yet referenced by a package manifest. Messages are ``### USER`` / ``### ASSISTANT`` blocks, or for older spools any
  legacy role heading (``USER:``, ``### User``, ``**User**``, backslash-escaped ``### User``); a
  spool with no role headings at all is packaged as one unstructured unit. The active
  spool is sealed only once the registry marks it ``legacy_frozen``.

Each package is sharded into exact byte slices of its legacy source (~100 messages,
hard max 130, cuts only before a user message), registered in ``packages.yaml`` with
``semantic_index: pending`` and listed in the canon's transcript index. The server's
``save_scene_index`` writes each package's scene index and marks it done; GAP resolution and
canon promotion stay with ``[[sync]]`` (00b section 12).

Dry run by default; ``--apply`` writes. Re-running is a no-op once everything is packaged.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
from pathlib import Path
import re
import subprocess
import sys

TARGET, PREFERRED_MIN, PREFERRED_MAX, HARD_MAX = 100, 75, 125, 130
EXPORT_ROLE = re.compile(rb'^\*\*(You|User|ChatGPT|Assistant)\*\*:[ \t]*\r?$', re.M)
SPOOL_ROLE = re.compile(rb'^### (USER|ASSISTANT)[ \t]*\r?$', re.M)
LEGACY_ROLE = re.compile(rb'^(?:### |\\#\\#\\# |\*\*|\\\*\\\*)?(USER|ASSISTANT|User|Assistant)'
                         rb'(?::|\*\*|\\\*\\\*)?[ \t]*\r?$', re.M)
USER_ROLES = {b'You', b'User', b'USER'}
TRAILING_SEPARATOR = re.compile(rb'\s*(?:^-{3,}[ \t]*\r?$\s*)*\Z', re.M)
# Canon id -> transcript-id prefix, filled from each canon's `prefix:` key in the registry
# (falls back to the canon id itself when a canon declares none).
PREFIXES: dict[str, str] = {}


class ImportError_(Exception):
    pass


# Registry -------------------------------------------------------------------

def load_registry(root: Path) -> dict[str, dict]:
    text = (root / 'control/branch_registry.yaml').read_text(encoding='utf-8')
    block = re.search(r'^branches:\s*\n(.*?)(?=^\S|\Z)', text, re.M | re.S).group(1)
    starts = list(re.finditer(r'^  ([A-Z0-9_-]+):\s*$', block, re.M))
    canons = {}
    for i, m in enumerate(starts):
        part = block[m.end():starts[i + 1].start() if i + 1 < len(starts) else len(block)]
        def one(key):
            found = re.search(rf'^      {key}:\s*(\S+)\s*$', part, re.M)
            return found.group(1) if found else None
        archive = re.search(r'^      archive:\s*\n((?:        - \S+\s*\n)+)', part, re.M)
        spool_dir = one('spool_dir')
        declared = re.search(r'^    prefix:\s*([A-Z0-9_]+)(?:\s+#.*)?\s*$', part, re.M)
        if declared:
            PREFIXES[m.group(1)] = declared.group(1)
        canons[m.group(1)] = {
            'path': re.search(r'^    path:\s*(\S+)\s*$', part, re.M).group(1),
            'active': one('active'),
            'active_status': one('active_status'),
            'legacy_source_root': one('legacy_source_root'),
            'archive': (re.findall(r'- (\S+)', archive.group(1)) if archive else []) + (
                sorted(p.relative_to(root).as_posix() for p in (root / spool_dir).glob('*.md')
                       if p.name != 'README.md') if spool_dir else []),
        }
    return canons


# Parsing --------------------------------------------------------------------

def messages(data: bytes, pattern: re.Pattern) -> list[tuple[int, bool]]:
    """(byte offset, is_user) for every message heading."""
    return [(m.start(), m.group(1) in USER_ROLES) for m in pattern.finditer(data)]


def dedupe(data: bytes) -> tuple[bytes, int]:
    """Drop message blocks byte-identical (role + body) to the block just before them."""
    starts = [offset for offset, _ in messages(data, EXPORT_ROLE)]
    if not starts:
        return data, 0
    bounds = starts + [len(data)]
    kept, previous, removed = [data[:starts[0]]], None, 0
    for start, end in zip(bounds, bounds[1:]):
        chunk = data[start:end]
        content = TRAILING_SEPARATOR.sub(b'', chunk)
        if content == previous:
            removed += 1
            continue
        kept.append(chunk)
        previous = content
    return b''.join(kept), removed


def plan_shards(data: bytes, msgs: list[tuple[int, bool]]) -> list[dict]:
    """Contiguous byte ranges covering ``data``; never splits before an assistant reply."""
    n = len(msgs)
    if n == 0:
        raise ImportError_('no messages found')
    shards, s = [], 0
    while s < n:
        if n - s <= HARD_MAX:
            k, reason = n, 'source-end'
        else:
            candidates = [k for k in range(s + 1, s + HARD_MAX + 1) if msgs[k][1]]
            if candidates:
                k = min(candidates, key=lambda k: (not PREFERRED_MIN <= k - s <= PREFERRED_MAX, abs(k - s - TARGET)))
                reason = 'user-message-boundary'
            else:
                k, reason = s + TARGET, 'forced-message-boundary'
        start = 0 if s == 0 else msgs[s][0]
        end = len(data) if k == n else msgs[k][0]
        shards.append({'start': start, 'end': end, 'first': s + 1, 'last': k, 'reason': reason})
        s = k
    return shards


def git_blob(data: bytes) -> str:
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


# Package writing ------------------------------------------------------------

def existing_manifests(canon_root: Path) -> list[str]:
    return [p.read_text(encoding='utf-8') for p in (canon_root / 'transcripts/sessions').glob('*/*/manifest.yaml')]


def next_id(canon: str, canon_root: Path, date: str) -> str:
    prefix = f"TX-{PREFIXES.get(canon, canon)}-{date.replace('-', '')}-"
    packages = (canon_root / 'transcripts/packages.yaml').read_text(encoding='utf-8')
    used = {int(n) for n in re.findall(re.escape(prefix) + r'(\d{3})', packages)}
    used |= {int(p.name[-3:]) for p in (canon_root / 'transcripts/sessions').glob(f'*/{prefix}*')}
    for manifest in (canon_root / 'transcripts/sessions').rglob('manifest.yaml'):  # incl. unregistered candidates
        used |= {int(n) for n in re.findall(r'^transcript_id:\s*' + re.escape(prefix) + r'(\d{3})', manifest.read_text(encoding='utf-8'), re.M)}
    return prefix + f'{max(used, default=0) + 1:03d}'


def write_package(root: Path, canon: str, canon_path: str, legacy_rel: str, *, date: str, title: str,
                  classification: str, source_name: str, source_sha256: str, notes: str, summary: str) -> str:
    canon_root = root / canon_path
    legacy = (root / legacy_rel).read_bytes()
    pattern = next((p for p in (EXPORT_ROLE, SPOOL_ROLE, LEGACY_ROLE) if p.search(legacy)), None)
    msgs = messages(legacy, pattern) if pattern else [(0, True)]  # unstructured: one unit
    shards = plan_shards(legacy, msgs)
    tid = next_id(canon, canon_root, date)
    package_dir = canon_root / 'transcripts/sessions' / date / tid
    package_dir.mkdir(parents=True)
    lines = [
        'schema: storyweave-transcript-package/v1', f'transcript_id: {tid}', f'canon: {canon}', f'date: {date}',
        f'title: {title}', f'classification: {classification}', 'status: immutable', 'canon_effect: evidence_only',
        f'source_original_name: {source_name}', f'source_sha256: {source_sha256}', 'notes: |',
        *(f'  {line}' for line in notes.splitlines()), 'sharding:',
        f'  target_messages: {TARGET}', f'  preferred_min_messages: {PREFERRED_MIN}',
        f'  preferred_max_messages: {PREFERRED_MAX}', f'  hard_max_messages: {HARD_MAX}',
        '  preserve_user_assistant_exchange: true', '  range_basis: retained-visible-message-ordinal', 'parts:',
    ]
    for seq, shard in enumerate(shards, 1):
        payload = legacy[shard['start']:shard['end']]
        name = f"shard-{seq:03d}_messages-{shard['first']:04d}-{shard['last']:04d}.md"
        (package_dir / name).write_bytes(payload)
        lines += [
            f'  - sequence: {seq:03d}', f'    file: {name}', f'    legacy_path: {legacy_rel}',
            f"    legacy_byte_start: {shard['start']}", f"    legacy_byte_end: {shard['end']}",
            f'    git_blob: {git_blob(payload)}', f'    bytes: {len(payload)}',
            f'    sha256: {hashlib.sha256(payload).hexdigest()}',
            f"    message_count: {shard['last'] - shard['first'] + 1}",
            f"    messages_start: {shard['first']:04d}", f"    messages_end: {shard['last']:04d}",
            f"    boundary_reason: {shard['reason']}",
        ]
    (package_dir / 'manifest.yaml').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    register(canon_root, tid, date, f'transcripts/sessions/{date}/{tid}/manifest.yaml')
    index_row(root, canon_path, tid, date, title, f'{len(msgs)} retained messages in {len(shards)} shard(s); {summary}')
    return f'{tid}: {len(msgs)} messages in {len(shards)} shards from {legacy_rel}'


def register(canon_root: Path, tid: str, date: str, manifest: str) -> None:
    path = canon_root / 'transcripts/packages.yaml'
    text = path.read_text(encoding='utf-8')
    order = max((int(n) for n in re.findall(r'^  - order:\s*(\d+)', text, re.M)), default=0) + 1
    entry = (f'  - order: {order:03d}\n    id: {tid}\n    date: {date}\n    manifest: {manifest}\n'
             '    semantic_index: pending\n')
    if '\nactive_spool:' in text:  # legacy layout: new packages go before the active spool
        text = text.replace('\nactive_spool:', '\n' + entry + 'active_spool:', 1)
    elif re.search(r'^packages:[ \t]*\[\][ \t]*$', text, re.M):  # fresh canon
        text = re.sub(r'^packages:[ \t]*\[\][ \t]*$', lambda m: 'packages:\n' + entry.rstrip('\n'), text, count=1, flags=re.M)
    else:  # append to the end of the packages: block
        block = re.search(r'^packages:[ \t]*\n(?:[ \t]+.*\n?)*', text, re.M)
        if not block:
            raise ImportError_(f'{path} has no packages: list')
        end = block.end()
        text = text[:end] + ('' if text[:end].endswith('\n') else '\n') + entry + text[end:]
    path.write_text(text, encoding='utf-8')


def index_row(root: Path, canon_path: str, tid: str, date: str, title: str, note: str) -> None:
    path = root / canon_path / '12_TRANSCRIPT_INDEX.md'
    lines = path.read_text(encoding='utf-8').split('\n')
    order = 1 + max((int(m.group(1)) for m in (re.match(r'^\| (\d+) \| `TX-', line) for line in lines) if m), default=0)
    row = f'| {order:03d} | `{tid}` | {date} | {title} | {note}; semantic index pending (`[[sync]]`) |'  # save_scene_index replaces this note
    heading = next((i for i, line in enumerate(lines) if re.match(r'^## Imported .*packages', line)), None)
    if heading is None:
        lines += ['', '## Imported packages', '', '| Order | Package ID | Date | Source | Coverage / note |',
                  '|---:|---|---|---|---|', row]
    else:
        i = heading + 1
        while i < len(lines) and not lines[i].startswith('|'):
            i += 1
        while i < len(lines) and lines[i].startswith('|'):
            i += 1
        lines.insert(i, row)
    path.write_text('\n'.join(lines), encoding='utf-8')


# Sources --------------------------------------------------------------------

def export_date(raw: bytes, name: str, today: str) -> str:
    stamp = re.search(rb'^Exported:\s*\w{3} (\w{3}) (\d{1,2}) (\d{4})', raw, re.M)
    if stamp:
        return dt.datetime.strptime(b' '.join(stamp.groups()).decode(), '%b %d %Y').date().isoformat()
    in_name = re.search(r'(\d{4}-\d{2}-\d{2})', name)
    return in_name.group(1) if in_name else today


def import_inbox(root: Path, canon: str, info: dict, today: str, apply: bool) -> list[str]:
    canon_root = root / info['path']
    inbox = canon_root / 'transcripts/inbox'
    report = []
    for upload in sorted(inbox.glob('*.md')) if inbox.is_dir() else []:
        if upload.name == 'README.md':
            continue
        raw = upload.read_bytes()
        try:
            raw.decode('utf-8')
        except UnicodeDecodeError:
            raise ImportError_(f'{upload.relative_to(root)} is not UTF-8')
        if not EXPORT_ROLE.search(raw):
            raise ImportError_(f'{upload.relative_to(root)} has no **You**:/**ChatGPT**: message blocks')
        digest = hashlib.sha256(raw).hexdigest()
        if any(f'source_sha256: {digest}' in m for m in existing_manifests(canon_root)):
            report.append(f'{upload.name}: already imported; removed from inbox')
            if apply:
                upload.unlink()
            continue
        date = export_date(raw, upload.name, today)
        title_match = re.match(rb'# (.+)', raw)
        title = title_match.group(1).decode().strip() if title_match else upload.stem
        clean, removed = dedupe(raw)
        if not apply:
            report.append(f'{upload.name}: would import ({len(messages(clean, EXPORT_ROLE))} messages, {removed} repeats removed)')
            continue
        source_dir = root / (info['legacy_source_root'] or f"{info['path']}/transcript_archive/source_imports") / date
        source_dir.mkdir(parents=True, exist_ok=True)
        raw_path = source_dir / upload.name
        if raw_path.exists():
            raw_path = source_dir / f'{upload.stem}_{digest[:8]}.md'
        raw_path.write_bytes(raw)
        upload.unlink()
        legacy = raw_path
        if removed:
            legacy = raw_path.with_name(raw_path.stem + '_deduplicated.md')
            legacy.write_bytes(clean)
        notes = (f'Imported from upload {upload.name}; {removed} immediately repeated byte-identical message blocks removed.\n'
                 f'Raw upload preserved at {raw_path.relative_to(root).as_posix()}.')
        report.append(write_package(
            root, canon, info['path'], legacy.relative_to(root).as_posix(), date=date, title=title,
            classification='exact_normalized' if removed else 'exact', source_name=upload.name,
            source_sha256=digest, notes=notes, summary=f'auto-imported export; {removed} immediate repeats removed'))
    return report


def last_commit_date(root: Path, rel: str, today: str) -> str:
    try:
        out = subprocess.run(['git', 'log', '-1', '--format=%cs', '--', rel], cwd=root, capture_output=True,
                             text=True, timeout=30, check=False).stdout.strip()
    except OSError:
        out = ''
    return out if re.fullmatch(r'\d{4}-\d{2}-\d{2}', out) else today


def seal_spools(root: Path, canon: str, info: dict, today: str, apply: bool) -> list[str]:
    canon_root = root / info['path']
    referenced = '\n'.join(existing_manifests(canon_root))
    report = []
    for rel in info['archive']:
        frozen = info['active_status'] == 'legacy_frozen'
        if (rel == info['active'] and not frozen) or f'legacy_path: {rel}\n' in referenced or not (root / rel).is_file():
            continue
        data = (root / rel).read_bytes()
        pattern = SPOOL_ROLE if SPOOL_ROLE.search(data) else LEGACY_ROLE
        count = len(messages(data, pattern))
        if not apply:
            report.append(f'{rel}: would seal ({count} messages)')
            continue
        report.append(write_package(
            root, canon, info['path'], rel, date=last_commit_date(root, rel, today), title=f'Sealed live spool {Path(rel).name}',
            classification='live_spool_capture', source_name=Path(rel).name, source_sha256=hashlib.sha256(data).hexdigest(),
            notes='Sealed rotated live spool; exact bytes of the spool file, which is now immutable.\n'
                  'GAP / receipt sections inside it are provenance only, never transcript text.'
                  + ('' if count else '\nNo role headings found; packaged as one unstructured unit (message_count 1).'),
            summary='sealed rotated live spool; GAP receipts inside are provenance only'))
    return report


def run(root: Path, apply: bool, today: str | None = None, only: str | None = None) -> list[str]:
    today = today or dt.datetime.now(dt.timezone.utc).date().isoformat()
    report = []
    for canon, info in load_registry(root).items():
        if only and canon != only.upper():
            continue
        report += import_inbox(root, canon, info, today, apply)
        report += seal_spools(root, canon, info, today, apply)
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--apply', action='store_true', help='write packages (default is a dry run)')
    parser.add_argument('--canon', help='limit to one registered canon')
    parser.add_argument('--root', default=Path(__file__).resolve().parents[2], type=Path)
    args = parser.parse_args()
    try:
        report = run(args.root, args.apply, only=args.canon)
    except ImportError_ as exc:
        print(f'FAIL: {exc}', file=sys.stderr)
        return 1
    print('\n'.join(report) if report else 'Nothing to import.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
