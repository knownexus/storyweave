#!/usr/bin/env python3
"""Build the search index that continuity_lookup reads, one folder per canon.

    python control/tools/build_search_index.py --out /tmp/index [--canon ID] [--stats]

CI runs this on every push to main and force-pushes the result to the orphan branch
`search-index`, so main never gets index commits. The server trusts an indexed file only
while its blob SHA matches the pinned commit; anything changed since is scanned live.

Layout of --out (all JSON gzipped, mtime 0, so identical input gives identical bytes):

    <CANON>/manifest.json.gz  schema, source_commit, files [[path, blob_sha, kind, first_chunk]],
                              starts [first line of each chunk, 1-based], lengths [tokens per chunk],
                              avgdl, common [words too frequent to index], aliases [[name, alias, ...]]
    <CANON>/p/<NNN>.json.gz   postings bucket: {word: [chunk_id_delta, tf, chunk_id_delta, tf, ...]}

A word's bucket is FNV-1a 32 of its UTF-8 bytes mod BUCKETS. The tokenizer and the hash are
mirrored exactly in server/src/searchindex.mjs; both test suites pin the same fixture.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

SCHEMA = 'storyweave-search-index/v1'
BUCKETS = 256
TARGET_CHARS = 2400   # a chunk closes at the next boundary after this many characters
MIN_CHARS = 300       # a heading or rule only starts a new chunk once the current one has this much
MAX_LINES = 40
COMMON_MIN_CHUNKS = 2000  # below this many chunks nothing is dropped as too common
COMMON_SHARE = 0.12       # a word in more than this share of chunks is dropped (and listed), unless it is a registered name

STOP = set((
    'the and for with that this from have was were are not but you your his her they them their will would '
    'there what when who how why into out over then than also just about'
).split())
SKIP_DIRS = ('ledger_archive/', 'state_archive/', 'transcripts/inbox/', 'registry/')
SKIP_FILES = {'13_PLOT_POINTS.md'}  # owner intentions, never canon evidence
TRANSCRIPT_DIRS = ('transcripts/', 'transcript_archive/')
WORD = re.compile(r"(?:[^\W_]|')+")
HEADING = re.compile(r'^#{1,6}\s')
RULE = re.compile(r'^\s*(?:---+|\*\*\*+)\s*$')


def tokenize(text: str) -> list[str]:
    """Words in order, repeats kept. Mirror of tokenize() in server/src/searchindex.mjs."""
    out = []
    for raw in WORD.findall(text.lower().replace('’', "'")):
        word = raw.strip("'")
        if word.endswith("'s"):
            word = word[:-2]
        if len(word) >= 3 and word not in STOP:
            out.append(word)
    return out


def bucket(word: str) -> int:
    h = 0x811C9DC5
    for byte in word.encode('utf-8'):
        h = ((h ^ byte) * 0x01000193) & 0xFFFFFFFF
    return h % BUCKETS


def kind_of(rel: str) -> str:
    if rel.startswith(TRANSCRIPT_DIRS):
        return 'transcript'
    if rel.startswith('character_sheets/'):
        return 'character_sheet'
    if rel.startswith('chapters/'):
        return 'chapter'
    return 'canon'


def indexed(rel: str) -> bool:
    return rel.endswith('.md') and not rel.startswith(SKIP_DIRS) and rel.split('/')[-1] not in SKIP_FILES


def chunks(text: str) -> list[int]:
    """0-based first lines of each chunk. Chunks cover the file: one ends where the next starts."""
    lines = text.split('\n')
    starts, start, size = [0], 0, 0
    for i, line in enumerate(lines):
        boundary = bool(HEADING.match(line) or RULE.match(line))
        if i > start and ((boundary and size >= MIN_CHARS) or size >= TARGET_CHARS or i - start >= MAX_LINES):
            starts.append(i)
            start, size = i, 0
        size += len(line) + 1
    return starts


def git_blob(data: bytes) -> str:
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def git_blobs(root: Path) -> dict[str, str]:
    """Blob SHAs as git stores them (respects eol filters); empty outside a git checkout."""
    try:
        out = subprocess.run(['git', '-C', str(root), 'ls-files', '-s', '--', 'canons'],
                             capture_output=True, text=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        return {}
    blobs = {}
    for line in out.splitlines():
        meta, _, path = line.partition('\t')
        blobs[path] = meta.split()[1]
    return blobs


def aliases(canon_dir: Path) -> list[list[str]]:
    groups = []
    for name in ('characters.yaml', 'locations.yaml'):
        path = canon_dir / 'registry' / name
        if not path.exists():
            continue
        try:
            import yaml
            data = yaml.safe_load(path.read_text(encoding='utf-8')) or {}
        except Exception:  # an unreadable registry must not stop the index
            continue
        for items in data.values():
            for item in items if isinstance(items, list) else []:
                if not isinstance(item, dict) or not isinstance(item.get('name'), str):
                    continue
                names = [item['name'], *[a for a in item.get('aliases') or [] if isinstance(a, str)]]
                names = [n for n in dict.fromkeys(n.strip() for n in names) if n and tokenize(n)]
                if names:
                    groups.append(names)  # single names too: they are never dropped as common
    return groups


def build_canon(root: Path, canon_dir: Path, blobs: dict[str, str]) -> dict:
    canon_rel = canon_dir.relative_to(root).as_posix()
    files, starts, lengths, postings = [], [], [], {}
    for path in sorted(p for p in canon_dir.rglob('*.md') if p.is_file()):
        rel = path.relative_to(canon_dir).as_posix()
        if not indexed(rel):
            continue
        data = path.read_bytes()
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            continue
        repo_path = f'{canon_rel}/{rel}'
        lines = text.split('\n')
        first = len(starts)
        bounds = chunks(text)
        for n, s in enumerate(bounds):
            e = bounds[n + 1] if n + 1 < len(bounds) else len(lines)
            words = tokenize('\n'.join(lines[s:e]))
            cid = len(starts)
            starts.append(s + 1)
            lengths.append(len(words))
            counts = {}
            for w in words:
                counts[w] = counts.get(w, 0) + 1
            for w, tf in counts.items():
                postings.setdefault(w, []).append((cid, tf))
        files.append([repo_path, blobs.get(repo_path) or git_blob(data), kind_of(rel), first])
    total = len(starts)
    groups = aliases(canon_dir)
    names = {w for g in groups for n in g for w in tokenize(n)}
    common = []
    if total >= COMMON_MIN_CHUNKS:
        limit = total * COMMON_SHARE
        common = sorted(w for w, p in postings.items() if len(p) > limit and w not in names)
        for w in common:
            del postings[w]
    return {
        'canon_path': canon_rel, 'files': files, 'starts': starts, 'lengths': lengths,
        'avgdl': round(sum(lengths) / total, 3) if total else 0, 'common': common,
        'aliases': groups, 'postings': postings,
    }


def gz(obj) -> bytes:
    return gzip.compress(json.dumps(obj, separators=(',', ':'), ensure_ascii=False, sort_keys=True).encode('utf-8'), mtime=0)


def write_canon(out: Path, canon: str, built: dict, source_commit: str) -> dict:
    folder = out / canon
    (folder / 'p').mkdir(parents=True, exist_ok=True)
    buckets: list[dict] = [{} for _ in range(BUCKETS)]
    for word, plist in built['postings'].items():
        flat, prev = [], 0
        for cid, tf in plist:
            flat += [cid - prev, tf]
            prev = cid
        buckets[bucket(word)][word] = flat
    sizes = 0
    for n, data in enumerate(buckets):
        blob = gz(data)
        sizes += len(blob)
        (folder / 'p' / f'{n:03d}.json.gz').write_bytes(blob)
    manifest = {k: v for k, v in built.items() if k != 'postings'}
    manifest.update(schema=SCHEMA, canon=canon, source_commit=source_commit, buckets=BUCKETS)
    blob = gz(manifest)
    (folder / 'manifest.json.gz').write_bytes(blob)
    return {'files': len(built['files']), 'chunks': len(built['starts']), 'words': len(built['postings']),
            'common': len(built['common']), 'manifest_bytes': len(blob), 'postings_bytes': sizes,
            'largest_bucket': max(len(gz(b)) for b in buckets)}


def head_commit(root: Path) -> str:
    try:
        return subprocess.run(['git', '-C', str(root), 'rev-parse', 'HEAD'], capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return 'working-tree'


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--root', default='.', help='repository root (default: current directory)')
    ap.add_argument('--out', required=True, help='output folder; becomes the search-index branch')
    ap.add_argument('--canon', help='only this canon ID')
    ap.add_argument('--stats', action='store_true', help='print sizes per canon')
    args = ap.parse_args(argv)
    root = Path(args.root).resolve()
    out = Path(args.out)
    blobs = git_blobs(root)
    source = head_commit(root)
    canons = sorted(d for d in (root / 'canons').iterdir() if d.is_dir() and (d / '00_CURRENT_STATE.md').exists())
    if args.canon:
        canons = [d for d in canons if d.name == args.canon]
        if not canons:
            print(f'No canon {args.canon} under canons/.', file=sys.stderr)
            return 1
    out.mkdir(parents=True, exist_ok=True)
    readme = ['# Search index', '', f'Built from `{source}` by `control/tools/build_search_index.py`.',
              'Generated: never edit. CI force-pushes this branch on every push to main.', '']
    for d in canons:
        stats = write_canon(out, d.name, build_canon(root, d, blobs), source)
        readme.append(f'- {d.name}: {stats["files"]} files, {stats["chunks"]} chunks')
        if args.stats:
            print(d.name, json.dumps(stats))
    (out / 'README.md').write_text('\n'.join(readme) + '\n', encoding='utf-8')
    print(f'Indexed {len(canons)} canon(s) from {source} into {out}.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
