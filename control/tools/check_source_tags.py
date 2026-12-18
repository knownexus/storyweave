#!/usr/bin/env python3
"""Check that a canon adapted from existing source material is cited.

Opt-in: run it only for canons based on a franchise or book. Reads `reference/SOURCES.md`
(a Markdown table whose first column is a source ID such as `S-LOTR-book`) and the canon's
bullet lines, and reports:

  ERROR    a bullet line with neither `[SRC <id> <location>]` nor `[STORY]`
  ERROR    `[SRC ...]` naming an ID that is not in the ledger, or with no location
  ERROR    a ledger row whose tier is not a whole number
  WARNING  an unknown qualifier after `;` in a citation. Qualifiers mark claim reliability:
           `[SRC S-id Bk1 Ch9; in-universe]`. Allowed: in-universe, author, disputed.
  WARNING  `[UNVERIFIED]` lines (resolve before relying on the canon)
  WARNING  ledger IDs that no canon line cites
  ERROR    a ledger row whose "Where" is a web URL and whose "Retrieved" is a date (a claim the
           assistant fetched it) but whose URL is not in reference/FETCH_LOG.jsonl, the log the
           Claude Code hook writes. Use `manual <date>` in "Retrieved" for pages you read yourself.
           Skip with --no-fetch-log (e.g. when not using Claude Code).
  ERROR    a "Retrieved" value that is none of: an ISO date, `manual <ISO date>`, `unverified`
  WARNING  a cited source whose "Retrieved" is `unverified` (remembered, not confirmed to exist)
  WARNING  a cited location (e.g. `Ch9`, `Book 2`, a heading) not found in the source file,
           when the ledger's "Where" column (6th) is a readable plain-text file; skip with
           --no-locations. Advisory only: it never fails the run, and cannot check PDFs,
           EPUBs, page numbers or a "Where" that is a URL, a directory or free text.

  python control/tools/check_source_tags.py --canon MAIN [--files 01_Character_Bible.md ...]

Exit code 1 if there are errors. Files checked by default hold story facts; `07a` (strict
knowledge-record syntax), `08`, `09`, `11` and `12` are skipped on purpose.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

DEFAULT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_FILES = [
    "01_Character_Bible.md",
    "03_Relationship_Map.md",
    "04_Timeline.md",
    "07_Rules_and_System_Mechanics.md",
    "10_World_Glossary.md",
]
SRC = re.compile(r"\[SRC\s+([^\s\]]+)([^\]]*)\]")
ID = re.compile(r"S-[A-Za-z0-9][A-Za-z0-9._-]*")
BULLET = re.compile(r"^\s*(?:[-*]|\d+\.)\s+\S")


def ledger_rows(text: str):
    """Yield (line_no, cells) for each ledger table row whose first column is an S- ID."""
    for n, line in enumerate(text.splitlines(), 1):
        if not line.lstrip().startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if cells and ID.fullmatch(cells[0].strip("`")):
            cells[0] = cells[0].strip("`")
            yield n, cells


def parse_ledger(text: str) -> tuple[dict[str, str], list[str]]:
    """Return ({id: tier}, errors) from the first column of the ledger's table rows."""
    sources: dict[str, str] = {}
    errors: list[str] = []
    for n, cells in ledger_rows(text):
        sid = cells[0]
        if sid in sources:
            errors.append(f"SOURCES.md:{n}: duplicate source ID {sid}")
        tier = cells[3] if len(cells) > 3 else ""
        if not tier.isdigit():
            errors.append(f"SOURCES.md:{n}: {sid} needs a whole-number tier in the 4th column")
        sources[sid] = tier
    return sources, errors


def parse_retrieved(text: str) -> dict[str, str]:
    """{id: the 7th column ("Retrieved")} for rows that have one."""
    return {c[0]: c[6] for _, c in ledger_rows(text) if len(c) > 6 and c[6]}


URL = re.compile(r"https?://[^\s|<>)\]]+", re.I)
QUALIFIERS = {"in-universe", "author", "disputed"}
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
FETCH_LOG = "reference/FETCH_LOG.jsonl"


def normalize_url(url: str) -> str:
    """Compare URLs ignoring scheme case, a leading www., the fragment and trailing slashes."""
    u = re.sub(r"#.*$", "", url.strip())
    m = re.match(r"(?i)^(https?)://([^/?]+)(.*)$", u)
    if not m:
        return u.lower()
    host = m.group(2).lower()
    host = host[4:] if host.startswith("www.") else host
    return f"{m.group(1).lower()}://{host}{m.group(3).rstrip('/')}"


def load_fetch_log(root: Path) -> set[str]:
    path = root / FETCH_LOG
    urls: set[str] = set()
    if path.is_file():
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if isinstance(rec, dict) and isinstance(rec.get("url"), str):
                urls.add(normalize_url(rec["url"]))
    return urls


def check_retrieval(ledger_text: str, logged: set[str] | None) -> list[str]:
    """Errors for malformed 'Retrieved' values and for URL rows claiming a fetch the log lacks."""
    errors: list[str] = []
    for n, cells in ledger_rows(ledger_text):
        if len(cells) < 7:
            continue
        sid, where, retrieved = cells[0], cells[5], cells[6]
        if not retrieved:
            continue
        ok = retrieved == "unverified" or DATE.fullmatch(retrieved) or re.fullmatch(r"manual\s+\d{4}-\d{2}-\d{2}", retrieved)
        if not ok:
            errors.append(f"SOURCES.md:{n}: {sid} Retrieved must be an ISO date, 'manual <date>' or 'unverified', not '{retrieved}'")
            continue
        url = URL.search(where)
        if logged is not None and url and DATE.fullmatch(retrieved) and normalize_url(url.group(0)) not in logged:
            errors.append(f"SOURCES.md:{n}: {sid} claims a fetch on {retrieved} but {url.group(0)} is not in {FETCH_LOG} (use 'manual {retrieved}' if you read it yourself)")
    return errors


def parse_where(text: str) -> dict[str, str]:
    """{id: the 6th column ("Where")} for rows that have one."""
    return {c[0]: c[5] for _, c in ledger_rows(text) if len(c) > 5 and c[5]}


TEXT_SUFFIXES = {".txt", ".md", ".markdown", ".html", ".htm", ".rst", ".srt", ".vtt", ".fountain", ".tex"}
MAX_TEXT_BYTES = 20_000_000


def load_source_texts(root: Path, where: dict[str, str]) -> dict[str, str]:
    """Read each ledger source whose Where is an existing plain-text file (relative to root, or absolute)."""
    texts: dict[str, str] = {}
    for sid, loc in where.items():
        path = Path(loc).expanduser()
        if not path.is_absolute():
            path = root / path
        try:
            if path.suffix.lower() in TEXT_SUFFIXES and path.is_file() and path.stat().st_size <= MAX_TEXT_BYTES:
                texts[sid] = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
    return texts


LABELS = {
    "ch": "chapter", "chap": "chapter", "chapter": "chapter",
    "bk": "book", "book": "book",
    "ep": "episode", "episode": "episode",
    "s": "season", "season": "season",
    "sc": "scene", "scene": "scene",
    "act": "act", "part": "part", "pt": "part",
    "vol": "volume", "volume": "volume",
}
WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]
TOKEN = re.compile(r"\b(" + "|".join(sorted(LABELS, key=len, reverse=True)) + r")\.?\s*([0-9]+|[ivxlcIVXLC]+)\b", re.I)


def roman(n: int) -> str:
    out = ""
    for value, sym in ((1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")):
        while n >= value:
            out += sym
            n -= value
    return out


def to_int(num: str) -> int | None:
    if num.isdigit():
        return int(num)
    values = {"i": 1, "v": 5, "x": 10, "l": 50, "c": 100}
    total, prev = 0, 0
    for ch in reversed(num.lower()):
        v = values.get(ch)
        if v is None:
            return None
        total += -v if v < prev else v
        prev = max(prev, v)
    return total


def locate(location: str, text: str) -> str | None:
    """Return a problem description if `location` is not found in `text`, else None."""
    haystack = re.sub(r"\s+", " ", text.lower())
    location = location.strip().strip(",;:.")
    tokens = list(TOKEN.finditer(location))
    if tokens:
        for m in tokens:
            label, n = LABELS[m.group(1).lower()], to_int(m.group(2))
            if not n:
                continue
            forms = {str(n), roman(n)} | ({WORDS[n]} if n < len(WORDS) else set())
            pattern = r"\b" + label + r"\.?\s*(?:" + "|".join(re.escape(f) for f in forms) + r")\b"
            if not re.search(pattern, haystack):
                return f"'{m.group(0)}' not found in the source file"
        return None
    if re.search(r"\bpp?\.?\s*\d+", location, re.I):
        return None  # page numbers cannot be checked in plain text
    needle = re.sub(r"\s+", " ", location.lower())
    if needle and needle not in haystack:
        return f"'{location}' not found in the source file"
    return None


def check_text(name: str, text: str, sources: dict[str, str], texts: dict[str, str] | None = None) -> tuple[list[str], list[str], set[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    cited: set[str] = set()
    in_fence = False
    for n, line in enumerate(text.splitlines(), 1):
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence or not BULLET.match(line):
            continue
        refs = SRC.findall(line)
        story = "[STORY]" in line
        unverified = "[UNVERIFIED]" in line
        for sid, full in refs:
            rest, _, qualifiers = full.partition(";")
            for q in (x.strip() for x in qualifiers.split(";") if x.strip()):
                if q.lower() not in QUALIFIERS:
                    warnings.append(f"{name}:{n}: [SRC {sid}] unknown qualifier '{q}' (use: {', '.join(sorted(QUALIFIERS))})")
            cited.add(sid)
            if sid not in sources:
                errors.append(f"{name}:{n}: [SRC {sid}] is not in reference/SOURCES.md")
            if not rest.strip():
                errors.append(f"{name}:{n}: [SRC {sid}] has no location (chapter, episode, page)")
            elif texts and sid in texts:
                problem = locate(rest, texts[sid])
                if problem:
                    warnings.append(f"{name}:{n}: [SRC {sid}] {problem}")
        if unverified:
            warnings.append(f"{name}:{n}: [UNVERIFIED] line")
        if not (refs or story or unverified):
            errors.append(f"{name}:{n}: untagged line (add [SRC <id> <location>] or [STORY])")
    return errors, warnings, cited


def check_canon(root: Path, canon: str, files: list[str], locations: bool = True, fetch_log: bool = True) -> tuple[list[str], list[str]]:
    ledger = root / "reference/SOURCES.md"
    if not ledger.is_file():
        return ["reference/SOURCES.md not found: build the source ledger first"], []
    ledger_text = ledger.read_text(encoding="utf-8")
    sources, errors = parse_ledger(ledger_text)
    texts = load_source_texts(root, parse_where(ledger_text)) if locations else {}
    errors += check_retrieval(ledger_text, load_fetch_log(root) if fetch_log else None)
    if not sources:
        errors.append("reference/SOURCES.md has no source rows (first column S-<id>)")
    warnings: list[str] = []
    cited: set[str] = set()
    for rel in files:
        path = root / "canons" / canon / rel
        if not path.is_file():
            warnings.append(f"{rel}: not found, skipped")
            continue
        e, w, c = check_text(rel, path.read_text(encoding="utf-8"), sources, texts)
        errors += e
        warnings += w
        cited |= c
    for sid in sorted(set(sources) - cited):
        warnings.append(f"ledger source {sid} is never cited")
    retrieved = parse_retrieved(ledger_text)
    for sid in sorted(cited):
        if retrieved.get(sid) == "unverified":
            warnings.append(f"cited source {sid} is still 'unverified' in the ledger: confirm it exists and cite from it")
    return errors, warnings


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--canon", required=True)
    ap.add_argument("--files", nargs="*", default=DEFAULT_FILES)
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    ap.add_argument("--no-locations", action="store_true", help="do not look for cited locations in source files")
    ap.add_argument("--no-fetch-log", action="store_true", help="do not require URL rows to appear in reference/FETCH_LOG.jsonl")
    args = ap.parse_args(argv)
    errors, warnings = check_canon(args.root, args.canon, args.files, locations=not args.no_locations, fetch_log=not args.no_fetch_log)
    for w in warnings:
        print(f"warning: {w}")
    for e in errors:
        print(f"error: {e}")
    print(f"source tags: {len(errors)} error(s), {len(warnings)} warning(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
