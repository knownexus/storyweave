#!/usr/bin/env python3
"""Draw a random sample of cited canon lines as an audit packet for an independent check.

The author of a line is a poor judge of whether it is true. Give this packet to a *fresh* session (or
another person) with access to the source files; they check each line against its citation and report
mismatches. Nothing here decides whether a line is correct.

  python control/tools/audit_sample.py --canon MAIN [--n 10] [--seed 1] [--files ...]
"""
from __future__ import annotations

import argparse
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_source_tags as cst  # noqa: E402


def collect(root: Path, canon: str, files: list[str]) -> list[tuple[str, int, str, str, str]]:
    """(file, line no, line, source id, location) for every bullet with an [SRC] citation."""
    out = []
    for rel in files:
        path = root / "canons" / canon / rel
        if not path.is_file():
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if not cst.BULLET.match(line):
                continue
            for sid, rest in cst.SRC.findall(line):
                out.append((rel, n, line.strip(), sid, rest.partition(";")[0].strip()))
    return out


def packet(root: Path, canon: str, files: list[str], n: int, seed: int | None) -> str:
    items = collect(root, canon, files)
    if not items:
        return "No cited lines found."
    rng = random.Random(seed)
    sample = rng.sample(items, min(n, len(items)))
    ledger = root / "reference/SOURCES.md"
    text = ledger.read_text(encoding="utf-8") if ledger.is_file() else ""
    rows = {c[0]: c for _, c in cst.ledger_rows(text)}
    lines = [
        f"# Audit packet: {canon}",
        "",
        f"{len(sample)} of {len(items)} cited lines. For each, open the source named, find the location, and",
        "report one of: SUPPORTED, UNSUPPORTED (the source does not say this), CONTRADICTED (the source says",
        "otherwise), or NOT FOUND (location or source unreachable). Quote the source passage you relied on.",
        "Do not fix anything; report only. Do not trust the canon line's own wording.",
        "",
    ]
    for i, (rel, n_, line, sid, loc) in enumerate(sample, 1):
        row = rows.get(sid)
        where = row[5] if row and len(row) > 5 else "(no Where in ledger)"
        title = row[1] if row else "(not in ledger)"
        lines += [f"## {i}. {rel}:{n_}", "", f"- Line: {line}", f"- Source: {sid}, {title}", f"- Where: {where}", f"- Location: {loc or '(none)'}", ""]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--canon", required=True)
    ap.add_argument("--n", type=int, default=10)
    ap.add_argument("--seed", type=int)
    ap.add_argument("--files", nargs="*", default=cst.DEFAULT_FILES)
    ap.add_argument("--root", type=Path, default=cst.DEFAULT_ROOT)
    args = ap.parse_args(argv)
    print(packet(args.root, args.canon, args.files, args.n, args.seed))
    return 0


if __name__ == "__main__":
    sys.exit(main())
