#!/usr/bin/env python3
"""Validate Storyweave immutable live-transcript captures and their CI-owned manifests.

A /transcript push adds a CAP-* file before the import workflow rebuilds the manifest, so by
default the manifest may lag: it must equal the rebuild over the captures below its
next_sequence. --strict-manifest (the import workflow's pre-push gate) requires the full rebuild.
"""
from __future__ import annotations

import argparse
import importlib.util
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('storyweave_live_transcript_capture',
                                              Path(__file__).with_name('live_transcript_capture.py'))
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)
ERRORS: list[str] = []


def fail(message: str) -> None:
    ERRORS.append(message)
    print(f"::error::{message}")


def validate(root: Path, strict: bool) -> None:
    try:
        routes = live.load_routes(root)
    except live.CaptureError as exc:
        fail(str(exc))
        return
    for canon, info in routes.items():
        manifest_path = root / info['capture_manifest']
        try:
            files = live.capture_files(root, info)
        except live.CaptureError as exc:
            fail(str(exc))
            continue
        errata = live.load_errata(root, info)
        captures = []
        for path in files:
            try:
                captures.append(live.parse_capture(path.read_bytes(), path.relative_to(root).as_posix(), canon, errata))
            except live.CaptureError as exc:
                fail(str(exc))
        try:
            captures = live.link_captures(captures)
        except live.CaptureError as exc:
            fail(str(exc))
            continue
        if len(captures) != len(files):
            continue
        retired_through, retired_ids = live.load_retired(root, info)
        for cap in captures:
            if cap['id'] in retired_ids or cap['sequence'] <= retired_through:
                fail(f"{cap['path']} uses retired capture ID or sequence (retired through {retired_through})")
        if not manifest_path.is_file():
            fail(f"missing live capture manifest: {info['capture_manifest']}")
            continue
        text = manifest_path.read_text(encoding='utf-8')
        next_seq = re.search(r'^next_sequence:\s*(\d+)\s*$', text, re.M)
        if not next_seq:
            fail(f"{info['capture_manifest']} has no next_sequence")
            continue
        covered = captures if strict else [c for c in captures if c['sequence'] < int(next_seq.group(1))]
        if text != live.render_manifest(canon, info, covered, retired_through):
            fail(f"{info['capture_manifest']} does not match the rebuild from "
                 f"{'all' if strict else 'its covered'} captures; run import_live_transcript_captures.py --apply")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--strict-manifest', action='store_true', help='require the manifest to cover every capture')
    parser.add_argument('--root', type=Path, default=ROOT)
    args = parser.parse_args()
    validate(args.root, args.strict_manifest)
    if ERRORS:
        print(f'Live transcript capture validation failed with {len(ERRORS)} error(s).')
        return 1
    print('Live transcript capture validation passed.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
