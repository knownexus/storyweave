#!/usr/bin/env python3
"""Draft a source ledger (reference/SOURCES.md) from a directory of source files.

One row per file. You still decide the tier, the "trusted for" note and the edition: the tier is
left blank on purpose, so `check_source_tags.py` fails until you fill it in.

  python control/tools/index_sources.py ~/books/lotr            # print the draft rows
  python control/tools/index_sources.py ~/books/lotr --write    # create reference/SOURCES.md,
                                                                # or append rows for new files

`--write` never edits or removes an existing row. Files already listed (same "Where") are skipped.
Hidden files and directories are ignored. Formats that cannot be read as plain text are listed with a
note saying how to read or convert them; nothing is converted for you.
"""
from __future__ import annotations

import argparse
import re
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_source_tags as cst  # noqa: E402

DEFAULT_ROOT = Path(__file__).resolve().parents[2]
HEADER = (
    "| ID | Title | Medium / edition | Tier | Trusted for | Where | Retrieved |\n"
    "|---|---|---|---|---|---|---|\n"
)
CONVERT = {
    ".pdf": "PDF (read in page ranges; scanned PDFs need OCR first)",
    ".epub": "EPUB (convert to text first, e.g. pandoc book.epub -t plain -o book.txt)",
    ".docx": "DOCX (convert to text first, e.g. pandoc book.docx -t plain -o book.txt)",
    ".mobi": "MOBI (convert to EPUB/text first)",
    ".azw3": "AZW3 (convert to EPUB/text first)",
    ".rtf": "RTF (convert to text first)",
}


def slug(stem: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "-", stem).strip("-")[:40].strip("-") or "source"


def describe(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in cst.TEXT_SUFFIXES:
        return f"Text file ({suffix.lstrip('.')}); edition unknown"
    if suffix in CONVERT:
        return CONVERT[suffix] + "; edition unknown"
    return f"{suffix.lstrip('.') or 'unknown'} file (not readable as text); edition unknown"


def scan(directory: Path) -> list[Path]:
    files = []
    for p in sorted(directory.rglob("*")):
        rel = p.relative_to(directory)
        if p.is_file() and not any(part.startswith(".") for part in rel.parts):
            files.append(p)
    return files


def where_for(path: Path, root: Path) -> str:
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return str(path.resolve())


def build_rows(files: list[Path], root: Path, taken_ids: set[str], taken_where: set[str], today: str) -> list[str]:
    rows = []
    for path in files:
        where = where_for(path, root)
        if where in taken_where:
            continue
        base = "S-" + slug(path.stem)
        sid, n = base, 2
        while sid in taken_ids:
            sid, n = f"{base}-{n}", n + 1
        taken_ids.add(sid)
        title = re.sub(r"[_\-]+", " ", path.stem).strip()
        rows.append(f"| {sid} | {title} | {describe(path)} |  |  | {where} | {today} |")
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("directory", type=Path)
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    ap.add_argument("--write", action="store_true", help="create or append to reference/SOURCES.md")
    args = ap.parse_args(argv)

    directory = args.directory.expanduser()
    if not directory.is_dir():
        print(f"error: {directory} is not a directory", file=sys.stderr)
        return 2
    files = scan(directory)
    if not files:
        print(f"error: no files found under {directory}", file=sys.stderr)
        return 2

    ledger = args.root / "reference/SOURCES.md"
    existing = ledger.read_text(encoding="utf-8") if ledger.is_file() else ""
    taken_ids = {c[0] for _, c in cst.ledger_rows(existing)}
    taken_where = {c[5] for _, c in cst.ledger_rows(existing) if len(c) > 5}
    rows = build_rows(files, args.root, taken_ids, taken_where, date.today().isoformat())

    unreadable = [f for f in files if f.suffix.lower() not in cst.TEXT_SUFFIXES]
    if not args.write:
        print(HEADER + "\n".join(rows) if rows else "nothing new to add")
    elif rows:
        ledger.parent.mkdir(parents=True, exist_ok=True)
        body = "\n".join(rows) + "\n"
        if existing:
            ledger.write_text(existing.rstrip("\n") + "\n" + body, encoding="utf-8")
        else:
            ledger.write_text(HEADER + body, encoding="utf-8")
        print(f"wrote {len(rows)} row(s) to {ledger}")
    else:
        print("nothing new to add")
    print(f"{len(rows)} new, {len(files) - len(rows)} already listed; fill in tier, trusted-for and edition by hand")
    absolute = [r for r in rows if "| /" in r or "| ~" in r or ":\\" in r]
    if absolute:
        print(f"note: {len(absolute)} row(s) use absolute paths (files outside this repo); they will show your local folder names in a committed ledger. Edit 'Where' if that matters")
    if unreadable:
        print(f"note: {len(unreadable)} file(s) are not plain text; convert them, or read PDFs in page ranges")
    return 0


if __name__ == "__main__":
    sys.exit(main())
