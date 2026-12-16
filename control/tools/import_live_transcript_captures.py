#!/usr/bin/env python3
"""Package unregistered immutable CAP-* live transcript chunks as normal TX-* packages and
rebuild each canon's CI-owned live-capture boundary manifest from the committed captures."""
from __future__ import annotations

import argparse
import importlib.util
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent


def _load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


base = _load('storyweave_import_transcripts', 'import_transcripts.py')
live = _load('storyweave_live_transcript_capture', 'live_transcript_capture.py')


def run(root: Path, apply: bool, only: str | None = None) -> list[str]:
    report = []
    routes = live.load_routes(root)
    base.PREFIXES.update(live.PREFIXES)  # TX ids use the registry's per-canon prefix
    for canon, info in routes.items():
        if only and canon != only.upper():
            continue
        captures = live.load_captures(root, canon, info)
        canon_root = root / info['path']
        referenced = '\n'.join(base.existing_manifests(canon_root))
        for cap in captures:
            rel = cap['path']
            if f'legacy_path: {rel}\n' in referenced:
                continue
            count = len(cap['messages'])
            if not apply:
                report.append(f"{rel}: would package live capture ({count} messages, overlap {cap['overlap']})")
                continue
            report.append(base.write_package(
                root, canon, info['path'], rel, date=cap['date'], title=f"Live capture {cap['id']}",
                classification='live_capture_chunk', source_name=Path(rel).name, source_sha256=cap['sha256'],
                notes='Immutable transcript-only /transcript capture chunk.\n'
                      'The CAP file is the exact evidence source; packaging does not rewrite it.\n'
                      f"overlap_with_previous: {cap['overlap']} (leading messages proven byte-identical "
                      'to the end of the previous capture stream; index from the next message)',
                summary='immutable live capture chunk'))
            referenced += f'\nlegacy_path: {rel}\n'
        manifest = root / info['capture_manifest']
        text = live.render_manifest(canon, info, captures, live.load_retired(root, info)[0])
        if not manifest.is_file() or manifest.read_text(encoding='utf-8') != text:
            if apply:
                manifest.parent.mkdir(parents=True, exist_ok=True)
                manifest.write_text(text, encoding='utf-8')
            report.append(f"{info['capture_manifest']}: {'rebuilt' if apply else 'would rebuild'} "
                          f'({len(captures)} capture(s))')
    return report


FALLBACK_TITLE = 'repo transcript: package new transcript sources'
PACKAGED_CAPTURE = re.compile(r' from canons/([A-Z0-9_-]+)/\S*/(CAP-[A-Z]+-\d{8}-(\d{6}))\.md$')
REBUILT_MANIFEST = re.compile(r'^canons/([A-Z0-9_-]+)/\S*manifest\.yaml: (rebuilt|would rebuild) ')
IDLE = ('Nothing to import.', 'No unregistered live captures.')


def commit_title(report_lines: list[str]) -> str:
    """Title for the import bot's commit (00c §12): name the captures when the run only
    packaged live captures of one canon, otherwise fall back to the generic title."""
    canons, sequences = set(), []
    for line in (l.strip() for l in report_lines):
        if not line or line in IDLE:
            continue
        rebuilt, packaged = REBUILT_MANIFEST.match(line), PACKAGED_CAPTURE.search(line)
        if rebuilt:
            canons.add(rebuilt.group(1))
        elif packaged:
            canons.add(packaged.group(1))
            sequences.append(packaged.group(3))
        else:
            return FALLBACK_TITLE  # inbox exports, sealed spools or anything unexpected
    if len(canons) != 1:
        return FALLBACK_TITLE
    canon = canons.pop()
    if not sequences:
        return f'{canon} transcript: rebuild live capture manifest'
    sequences.sort()
    span = sequences[0] if len(sequences) == 1 else f'{sequences[0]}-{sequences[-1]}'
    return f'{canon} transcript: package CAP {span}'


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--canon')
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument('--commit-title', type=Path, metavar='REPORT',
                        help='print the import commit title for a saved run report and exit')
    args = parser.parse_args()
    if args.commit_title:
        print(commit_title(args.commit_title.read_text(encoding='utf-8').splitlines()))
        return 0
    try:
        report = run(args.root, args.apply, args.canon)
    except (live.CaptureError, base.ImportError_) as exc:
        print(f'FAIL: {exc}', file=sys.stderr)
        return 1
    print('\n'.join(report) if report else 'No unregistered live captures.')
    return 0

if __name__ == '__main__':
    sys.exit(main())
