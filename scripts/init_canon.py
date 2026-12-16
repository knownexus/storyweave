#!/usr/bin/env python3
"""Render templates/canon/ into canons/<CANON_ID>/ and register it in control/branch_registry.yaml.

Usage: init_canon.py CANON_ID [--prefix MN] [--root DIR]
Never overwrites existing files; skips registration if the canon is already registered.
"""
import argparse
import re
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument('canon_id')
p.add_argument('--prefix')
p.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
a = p.parse_args()
if not re.fullmatch(r'[A-Z0-9_-]+', a.canon_id):
    raise SystemExit('canon id must match [A-Z0-9_-]+')
prefix = a.prefix or a.canon_id
if not re.fullmatch(r'[A-Z0-9_]+', prefix):
    raise SystemExit('prefix must match [A-Z0-9_]+')
src, dst = a.root / 'templates/canon', a.root / 'canons' / a.canon_id
written = skipped = 0
for f in sorted(x for x in src.rglob('*') if x.is_file()):
    out = dst / f.relative_to(src)
    if out.exists():
        skipped += 1
        continue
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(f.read_text(encoding='utf-8').replace('{{CANON_ID}}', a.canon_id).replace('{{PREFIX}}', prefix), encoding='utf-8')
    written += 1


def register(root: Path, canon_id: str, prefix: str) -> bool:
    """Append the canon's entry to the branches: block. Returns False if already registered."""
    path = root / 'control/branch_registry.yaml'
    text = path.read_text(encoding='utf-8')
    block = re.search(r'^branches:[ \t]*\n(.*?)(?=^\S|\Z)', text, re.M | re.S)
    if not block:
        raise SystemExit('control/branch_registry.yaml has no branches: block')
    if re.search(rf'^  {re.escape(canon_id)}:\s*$', block.group(1), re.M):
        return False
    entry = (f'  {canon_id}:\n    path: canons/{canon_id}\n    prefix: {prefix}\n    transcript:\n'
             f'      capture_manifest: canons/{canon_id}/transcripts/live/manifest.yaml\n'
             f'      capture_root: canons/{canon_id}/transcripts/live/captures\n')
    body = block.group(1)
    if body and not body.endswith('\n'):
        body += '\n'
    path.write_text(text[:block.start(1)] + body + entry + text[block.end(1):], encoding='utf-8')
    return True


registered = register(a.root, a.canon_id, prefix)
print(f'{a.canon_id}: wrote {written}, skipped {skipped} existing; '
      + ('registered in control/branch_registry.yaml' if registered else 'already registered'))
