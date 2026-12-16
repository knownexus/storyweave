#!/usr/bin/env python3
"""In-world dates driven by config/calendar.yaml (replaces the story-specific mst_date.py).

Format: "<era>, Year N, Day N, HH:MM <zone>" (era, zone and the time are configurable/optional).
Elapsed day 0 is Year 1, Day 1; years have `days_per_year` 24-hour days.

  python control/tools/calendar_tool.py --elapsed 6228          # elapsed days -> date
  python control/tools/calendar_tool.py --date "Year 18, Day 109" [--add 3]
  python control/tools/calendar_tool.py --check [--canon ID]    # state Time line uses the format
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    yaml = None

DEFAULT_ROOT = Path(__file__).resolve().parents[2]
DEFAULTS = {"era": None, "zone": None, "year_word": "Year", "day_word": "Day", "days_per_year": 360}
WORD = re.compile(r"[A-Za-z][A-Za-z ]*")


class CalendarError(ValueError):
    pass


class Calendar:
    def __init__(self, config: dict | None = None):
        cfg = dict(DEFAULTS, **(config or {}))
        unknown = set(cfg) - set(DEFAULTS)
        if unknown:
            raise CalendarError(f"unknown calendar keys: {sorted(unknown)}")
        days = cfg["days_per_year"]
        if not isinstance(days, int) or isinstance(days, bool) or days < 1:
            raise CalendarError("days_per_year must be a positive integer")
        for key in ("year_word", "day_word"):
            if not isinstance(cfg[key], str) or not WORD.fullmatch(cfg[key]):
                raise CalendarError(f"{key} must be letters and spaces")
        for key in ("era", "zone"):
            if cfg[key] is not None and (not isinstance(cfg[key], str) or not cfg[key].strip() or "," in cfg[key]):
                raise CalendarError(f"{key} must be null or a non-empty string without commas")
        if cfg["year_word"].lower() == cfg["day_word"].lower():
            raise CalendarError("year_word and day_word must differ")
        self.era, self.zone = cfg["era"], cfg["zone"]
        self.year_word, self.day_word, self.days = cfg["year_word"], cfg["day_word"], days
        self.pattern = re.compile(
            rf"{re.escape(self.year_word)} (\d+), {re.escape(self.day_word)} (\d+)"
            + (rf"(?:, (?:about )?(\d{{1,2}}):(\d{{2}})(?: {re.escape(self.zone)})?)?" if self.zone else
               r"(?:, (?:about )?(\d{1,2}):(\d{2}))?"))

    @classmethod
    def load(cls, root: Path = DEFAULT_ROOT) -> "Calendar":
        path = Path(root) / "config/calendar.yaml"
        if yaml is None:
            raise CalendarError("PyYAML is required to read config/calendar.yaml (pip install pyyaml)")
        data = (yaml.safe_load(path.read_text(encoding="utf-8")) or {}) if path.exists() else {}
        section = data.get("calendar") or {}
        if not isinstance(section, dict):
            raise CalendarError("calendar: must be a mapping")
        return cls(section)

    def to_date(self, elapsed: int) -> tuple[int, int]:
        if elapsed < 0:
            raise CalendarError("elapsed days must be >= 0")
        return elapsed // self.days + 1, elapsed % self.days + 1

    def to_elapsed(self, year: int, day: int) -> int:
        if year < 1 or not 1 <= day <= self.days:
            raise CalendarError(f"invalid date {self.year_word} {year}, {self.day_word} {day}")
        return (year - 1) * self.days + (day - 1)

    def fmt(self, year: int, day: int, time: str | None = None) -> str:
        out = (f"{self.era}, " if self.era else "") + f"{self.year_word} {year}, {self.day_word} {day}"
        return out + (f", {time}" + (f" {self.zone}" if self.zone else "") if time else "")

    def parse(self, text: str) -> tuple[int, int, str | None]:
        m = self.pattern.search(text)
        if not m:
            raise CalendarError(f"no '{self.year_word} N, {self.day_word} N' date in: {text!r}")
        year, day = int(m.group(1)), int(m.group(2))
        self.to_elapsed(year, day)
        time = None
        if m.group(3) is not None:
            hh, mm = int(m.group(3)), int(m.group(4))
            if hh > 23 or mm > 59:
                raise CalendarError(f"invalid time {hh}:{mm:02d}")
            time = f"{hh:02d}:{mm:02d}"
        return year, day, time

    def check_state(self, text: str) -> list[str]:
        line = next((l for l in text.splitlines() if l.startswith("**Time:**")), None)
        if line is None:
            return ["state has no **Time:** line"]
        if "TODO" in line:  # a freshly scaffolded canon has not set its time yet
            return []
        shape = f"'{self.fmt(1, 1, '00:00' if self.zone else None)}'".replace("Year 1", f"{self.year_word} N")
        if self.era and self.era not in line:
            return [f"state **Time:** line must name the era {self.era!r} (expected {shape})"]
        if self.zone and f" {self.zone}" not in line:
            return [f"state **Time:** line must carry a time and zone (expected {shape})"]
        try:
            self.parse(line)
        except CalendarError as exc:
            return [f"state **Time:** line: {exc}"]
        return []


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--elapsed", type=int, help="days since the epoch (0 = Year 1, Day 1)")
    ap.add_argument("--date", help='a date such as "Year 18, Day 109, 20:00"')
    ap.add_argument("--add", type=int, default=0, help="days to add (negative to subtract)")
    ap.add_argument("--check", action="store_true", help="check the state's Time line")
    ap.add_argument("--canon", help="canon id for --check (default: primary)")
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    a = ap.parse_args()
    try:
        cal = Calendar.load(a.root)
        if a.check:
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            from scene_registry import Canon
            errors = cal.check_state(Canon(a.root, a.canon).state.read_text(encoding="utf-8"))
            for e in errors:
                print("ERROR: " + e)
            print(f"calendar check: {len(errors)} error(s)")
            return 1 if errors else 0
        if a.elapsed is not None:
            elapsed, time = a.elapsed, None
        elif a.date:
            y, d, time = cal.parse(a.date)
            elapsed = cal.to_elapsed(y, d)
        else:
            ap.error("give --elapsed, --date or --check")
        elapsed += a.add
        y, d = cal.to_date(elapsed)
        print(f"{cal.fmt(y, d, time)}  (elapsed day {elapsed:,})")
        return 0
    except CalendarError as exc:
        print("ERROR: " + str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main())
