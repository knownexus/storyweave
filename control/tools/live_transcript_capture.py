#!/usr/bin/env python3
"""Storyweave immutable live-transcript captures: shared parsing plus a local capture writer.

A ``/transcript`` run writes exactly one new ``CAP-*`` file (schema v2) holding the exact
visible chat as ``### USER`` / ``### ASSISTANT`` blocks. Writers never hash anything and never
touch the manifest: hashes, proven contiguous role+SHA overlap and the rolling boundary
manifest are all derived from the committed capture bytes by this module, which the import
workflow and the validator share. Unavailable text is never reconstructed.

As a CLI this writes one v2 capture from a serialized tail in a local checkout. Dry run by
default; --apply writes the capture file, which the caller commits.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import sys

ROLE_RE = re.compile(rb'^### (USER|ASSISTANT)[ \t]*\r?$', re.M)
CAPTURE_ID = re.compile(r'^CAP-([A-Z0-9_]+)-(\d{8})-(\d{6})$')
SCHEMAS = ('storyweave-live-capture/v1', 'storyweave-live-capture/v2')
MANIFEST_SCHEMA = 'storyweave-live-capture-manifest/v2'
# Canon id -> capture-id prefix, filled by load_routes() from `prefix:` in the registry
# (falls back to the canon id itself).
PREFIXES: dict[str, str] = {}
RECENT_WINDOW = 64
EXCERPT_CHARS = 160
V1_MARKER = b'## Exact visible messages\n\n'


class CaptureError(Exception):
    pass


# Routing --------------------------------------------------------------------

def load_routes(root: Path) -> dict[str, dict[str, str]]:
    """Every registered canon with live-capture routing: path, capture_manifest, capture_root."""
    text = (root / 'control/branch_registry.yaml').read_text(encoding='utf-8')
    branches = re.search(r'^branches:\s*\n(.*?)(?=^\S|\Z)', text, re.M | re.S)
    if not branches:
        raise CaptureError('registry has no branches block')
    starts = list(re.finditer(r'^  ([A-Z0-9_-]+):\s*$', branches.group(1), re.M))
    out = {}
    for i, m in enumerate(starts):
        canon = m.group(1)
        part = branches.group(1)[m.end():starts[i + 1].start() if i + 1 < len(starts) else len(branches.group(1))]
        path = re.search(r'^    path:\s*(\S+)\s*$', part, re.M)
        declared = re.search(r'^    prefix:\s*([A-Z0-9_]+)(?:\s+#.*)?\s*$', part, re.M)
        if declared:
            PREFIXES[canon] = declared.group(1)
        capture_root = re.search(r'^      capture_root:\s*(\S+)\s*$', part, re.M)
        capture_manifest = re.search(r'^      capture_manifest:\s*(\S+)\s*$', part, re.M)
        if bool(capture_root) != bool(capture_manifest):
            raise CaptureError(f'{canon} must register capture_manifest and capture_root together')
        if capture_root and path:
            out[canon] = {'path': path.group(1), 'capture_root': capture_root.group(1),
                          'capture_manifest': capture_manifest.group(1)}
    return out


# Messages -------------------------------------------------------------------

def split_messages(data: bytes) -> list[tuple[str, bytes]]:
    matches = list(ROLE_RE.finditer(data))
    if not matches:
        raise CaptureError('input contains no ### USER / ### ASSISTANT message blocks')
    prefix = data[:matches[0].start()]
    if prefix.strip():
        raise CaptureError('input must contain only message blocks; unexpected bytes precede first role heading')
    out: list[tuple[str, bytes]] = []
    for i, match in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(data)
        body = data[match.end():end]
        if body.startswith(b'\r\n\r\n'):
            body = body[4:]
        elif body.startswith(b'\n\n'):
            body = body[2:]
        elif body.startswith(b'\r\n'):
            body = body[2:]
        elif body.startswith(b'\n'):
            body = body[1:]
        body = body.rstrip(b'\r\n')
        out.append((match.group(1).decode('ascii'), body))
    return out


def render_messages(messages: list[tuple[str, bytes]]) -> bytes:
    chunks = []
    for role, body in messages:
        chunks.append(b'### ' + role.encode('ascii') + b'\n\n' + body + b'\n')
    return b'\n'.join(chunks)


def fingerprint(role: str, body: bytes) -> str:
    return hashlib.sha256(role.encode('ascii') + b'\0' + body).hexdigest()


def fingerprints(messages: list[tuple[str, bytes]]) -> list[tuple[str, str]]:
    return [(role, fingerprint(role, body)) for role, body in messages]


def longest_proven_overlap(recent: list[tuple[str, str]], candidate: list[tuple[str, str]]) -> int:
    max_k = min(len(recent), len(candidate))
    for k in range(max_k, 0, -1):
        if recent[-k:] == candidate[:k]:
            return k
    return 0


# Captures -------------------------------------------------------------------

def errata_path(info: dict[str, str]) -> str:
    return f"{Path(info['capture_manifest']).parent.as_posix()}/errata.yaml"


def load_errata(root: Path, info: dict[str, str]) -> dict[str, tuple[str, str]]:
    """capture_id -> (declared, actual) payload SHA-256 for recorded v1 header errors."""
    path = root / errata_path(info)
    if not path.is_file():
        return {}
    text = path.read_text(encoding='utf-8')
    return {cid: (declared, actual) for cid, declared, actual in re.findall(
        r'^  - capture_id:\s*(\S+)\s*\n    field:\s*message_payload_sha256\s*\n'
        r'    declared:\s*([0-9a-f]{64})\s*\n    actual:\s*([0-9a-f]{64})\s*$', text, re.M)}


def retired_path(info: dict[str, str]) -> str:
    return f"{Path(info['capture_manifest']).parent.as_posix()}/retired.yaml"


def load_retired(root: Path, info: dict[str, str]) -> tuple[int, set[str]]:
    """(retired_through_sequence, retired capture IDs) from the canon's retirement record.

    Retired captures were deleted after their bytes were held elsewhere (a TX package shard or
    an imported chat export); their sequence numbers are never reused."""
    path = root / retired_path(info)
    if not path.is_file():
        return 0, set()
    text = path.read_text(encoding='utf-8')
    through = re.search(r'^retired_through_sequence:\s*(\d+)\s*$', text, re.M)
    return (int(through.group(1)) if through else 0,
            set(re.findall(r'^  - capture_id:\s*(\S+)\s*$', text, re.M)))


def parse_capture(data: bytes, rel: str, canon: str, errata: dict[str, tuple[str, str]]) -> dict:
    """Parse and check one capture. Everything before the first role heading is header."""
    try:
        data.decode('utf-8')
    except UnicodeDecodeError as exc:
        raise CaptureError(f'{rel} is not UTF-8') from exc
    first = ROLE_RE.search(data)
    if not first:
        raise CaptureError(f'{rel} contains no visible message blocks')
    header = data[:first.start()].decode('utf-8')
    def field(name: str, pattern: str = r'\S+') -> str | None:
        m = re.search(rf'^{re.escape(name)}:\s*({pattern})\s*$', header, re.M)
        return m.group(1) if m else None
    schema, cid = field('schema'), field('capture_id')
    if schema not in SCHEMAS:
        raise CaptureError(f'{rel} has unsupported capture schema {schema}')
    if field('canon') != canon:
        raise CaptureError(f'{rel} canon does not match {canon}')
    match = CAPTURE_ID.fullmatch(cid or '')
    if not match or match.group(1) != PREFIXES.get(canon, canon) or Path(rel).stem != cid:
        raise CaptureError(f'{rel} has invalid capture ID {cid} for {canon}')
    payload = data[first.start():]
    messages = split_messages(payload)
    if schema == SCHEMAS[0]:
        # v1 writers hashed and counted in-model; keep checking what they declared.
        if V1_MARKER not in data or data.split(V1_MARKER, 1)[1] != payload:
            raise CaptureError(f'{rel} has no exact-visible-messages section')
        if render_messages(messages) != payload:
            raise CaptureError(f'{rel} exact-message payload is not canonical USER/ASSISTANT serialization')
        sequence = field('sequence', r'\d+')
        if sequence is None or int(sequence) != int(match.group(3)):
            raise CaptureError(f'{rel} sequence does not match its capture ID')
        declared_count = field('message_count', r'\d+')
        if declared_count is None or int(declared_count) != len(messages):
            raise CaptureError(f'{rel} message_count says {declared_count}, found {len(messages)}')
        declared = field('message_payload_sha256', r'[0-9a-f]{64}')
        actual = hashlib.sha256(payload).hexdigest()
        if declared != actual and errata.get(cid) != (declared, actual):
            raise CaptureError(f'{rel} message payload SHA-256 mismatch')
    return {
        'id': cid,
        'path': rel,
        'sequence': int(match.group(3)),
        'date': dt.datetime.strptime(match.group(2), '%Y%m%d').date().isoformat(),
        'sha256': hashlib.sha256(data).hexdigest(),
        'messages': messages,
    }


def link_captures(captures: list[dict]) -> list[dict]:
    """Order captures by sequence and set each one's proven overlap with the stream before it."""
    ordered = sorted(captures, key=lambda c: c['sequence'])
    recent: list[tuple[str, str]] = []
    for prev, cap in zip([None] + ordered, ordered):
        if prev and prev['sequence'] == cap['sequence']:
            raise CaptureError(f"{cap['path']} reuses sequence {cap['sequence']} of {prev['path']}")
        fps = fingerprints(cap['messages'])
        cap['overlap'] = longest_proven_overlap(recent, fps)
        recent = (recent + fps[cap['overlap']:])[-RECENT_WINDOW:]
    return ordered


def capture_files(root: Path, info: dict[str, str]) -> list[Path]:
    capture_root = root / info['capture_root']
    if not capture_root.is_dir():
        raise CaptureError(f"missing live capture root: {info['capture_root']}")
    return sorted(capture_root.glob('CAP-*.md'))


def load_captures(root: Path, canon: str, info: dict[str, str]) -> list[dict]:
    errata = load_errata(root, info)
    return link_captures([parse_capture(p.read_bytes(), p.relative_to(root).as_posix(), canon, errata)
                          for p in capture_files(root, info)])


# Manifest -------------------------------------------------------------------

def excerpt(body: bytes) -> tuple[str, str]:
    text = ' '.join(body.decode('utf-8', errors='replace').split())
    return text[:EXCERPT_CHARS], text[-EXCERPT_CHARS:]


def render_manifest(canon: str, info: dict[str, str], captures: list[dict], retired_through: int = 0) -> str:
    """The CI-owned boundary manifest for linked ``captures``. Writers only ever read it."""
    lines = [
        '# Derived from the CAP-* files by control/tools/import_live_transcript_captures.py',
        '# (.github/workflows/import_transcripts.yml). Never edit by hand; /transcript only reads it.',
        f'schema: {MANIFEST_SCHEMA}',
        f'canon: {canon}',
        f"capture_root: {info['capture_root']}",
        f"next_sequence: {max(captures[-1]['sequence'] if captures else 0, retired_through) + 1}",
        f'total_captures: {len(captures)}',
        f"total_messages: {sum(len(c['messages']) - c['overlap'] for c in captures)}",
    ]
    if not captures:
        return '\n'.join(lines + ['last_capture: null', 'last_message: null']) + '\n'
    last = captures[-1]
    role, body = last['messages'][-1]
    starts, ends = excerpt(body)
    lines += [
        'last_capture:',
        f"  id: {last['id']}",
        f"  path: {last['path']}",
        f"  sha256: {last['sha256']}",
        f"  message_count: {len(last['messages'])}",
        f"  overlap_with_previous: {last['overlap']}",
        'last_message:',
        f'  role: {role}',
        f'  starts: {json.dumps(starts, ensure_ascii=False)}',
        f'  ends: {json.dumps(ends, ensure_ascii=False)}',
    ]
    return '\n'.join(lines) + '\n'


# Local capture writer -------------------------------------------------------

def plan(root: Path, canon: str, input_bytes: bytes, captured_at: str) -> dict:
    info = load_routes(root).get(canon)
    if not info:
        raise CaptureError(f'canon {canon} has no live-capture routing')
    captures = load_captures(root, canon, info)
    recent: list[tuple[str, str]] = []
    for cap in captures:
        recent = (recent + fingerprints(cap['messages'])[cap['overlap']:])[-RECENT_WINDOW:]

    candidate = split_messages(input_bytes)
    overlap = longest_proven_overlap(recent, fingerprints(candidate))
    new_messages = candidate[overlap:]
    if not new_messages:
        return {'noop': True, 'overlap': overlap, 'message_count': 0}

    try:
        when = dt.datetime.fromisoformat(captured_at.replace('Z', '+00:00'))
    except ValueError as exc:
        raise CaptureError(f'invalid --captured-at: {captured_at}') from exc
    seq = max(captures[-1]['sequence'] if captures else 0, load_retired(root, info)[0]) + 1
    capture_id = f"CAP-{PREFIXES.get(canon, canon)}-{when.date().strftime('%Y%m%d')}-{seq:06d}"
    rel = f"{info['capture_root'].rstrip('/')}/{capture_id}.md"
    if (root / rel).exists():
        raise CaptureError(f'capture path already exists: {rel}')
    capture_text = (
        '# Storyweave Live Transcript Capture\n\n'
        f'schema: {SCHEMAS[1]}\n'
        f'canon: {canon}\n'
        f'capture_id: {capture_id}\n'
        f'captured_at: {captured_at}\n'
        'source: exact-visible-chat-tail\n\n'
        '## Exact visible messages\n\n'
    ).encode('utf-8') + render_messages(new_messages)
    return {
        'noop': False,
        'capture_id': capture_id,
        'capture_path': rel,
        'capture_bytes': capture_text,
        'overlap': overlap,
        'message_count': len(new_messages),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--canon', required=True)
    parser.add_argument('--input', type=Path, help='serialized visible tail; stdin when omitted')
    parser.add_argument('--captured-at', default=dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace('+00:00', 'Z'))
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[2])
    args = parser.parse_args()
    canon = args.canon.upper()
    data = args.input.read_bytes() if args.input else sys.stdin.buffer.read()
    try:
        result = plan(args.root, canon, data, args.captured_at)
        if result['noop']:
            print(f"No new messages; {result['overlap']} candidate message(s) already captured.")
            return 0
        if args.apply:
            capture_path = args.root / result['capture_path']
            capture_path.parent.mkdir(parents=True, exist_ok=True)
            capture_path.write_bytes(result['capture_bytes'])
        verb = 'captured' if args.apply else 'would capture'
        print(f"{result['capture_id']}: {verb} {result['message_count']} message(s); "
              f"dropped {result['overlap']} proven-overlap message(s); {result['capture_path']}")
        return 0
    except CaptureError as exc:
        print(f'FAIL: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
