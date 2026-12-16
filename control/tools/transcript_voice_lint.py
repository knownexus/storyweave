#!/usr/bin/env python3
"""Warn about character-voice drift in roleplay transcripts, driven by config/voice.yaml.

Reads chat exports (``**You**:`` / ``**Assistant**:``) or packaged shards
(``### USER`` / ``### ASSISTANT``) and reports patterns an owner would otherwise correct by hand:

* ``marker``      a message-channel line (``> <icon> **Name:** text``) with the wrong or an invented icon;
* ``alias_leak``  a configured leak term said aloud within ``alias_scene_window`` messages of an alias;
* ``lexicon``     a speaker using one of their ``banned_phrases``;
* ``profanity``   a speaker who swears although ``swears: false``;
* ``repeat``      the same line spoken more than once;
* ``ooc``         owner turns carrying ((...)) corrections (a quality signal).

Every finding is a review prompt, never proof: the script reads text, not scenes.
It exits 0 unless ``--strict`` is given and something other than ``ooc`` was found.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass, field
import json
from pathlib import Path
import re
import sys

try:
    import yaml
except ImportError:
    yaml = None

SWEAR = re.compile(r"\b(fuck\w*|shit\w*|bastard\w*|bollocks|damn\w*|arsehole\w*|piss(?:ed|ing)?)\b", re.I)
ROLE = re.compile(r'^(?:\*\*(You|User|ChatGPT|Assistant|Claude)\*\*:|### (USER|ASSISTANT))[ \t]*$', re.M)
USER_ROLES = {'You', 'User', 'USER'}
HEADER_START = re.compile(r'#(\d+)[–-]#\d+ of \d+')
SPOKEN = re.compile(r'^(?!>)\s*\**([A-Z][\w\'-]*(?: [A-Z][\w\'-]*)?)\**:\**\s+(.+)$')
CHANNEL = re.compile(r'^>\s*(?:(\S+)\s+)?\*\*([^*:]+):\*\*\s*(.*)$')
OOC = re.compile(r'\(\((.+?)\)\)', re.S)
RULE_KEYS = {'marker', 'no_marker', 'swears', 'banned_phrases'}
TOP_KEYS = {'characters', 'aliases', 'leak_terms', 'alias_scene_window'}


class VoiceConfigError(ValueError):
    pass


@dataclass
class Line:
    msg: int
    speaker: str      # real name (aliases resolved)
    said_as: str      # name as written
    text: str
    marker: str | None   # icon, '' for an unmarked channel line, None for spoken dialogue


@dataclass
class Voice:
    marker: str | None = None
    no_marker: bool = False
    swears: bool = True
    banned: list[str] = field(default_factory=list)


@dataclass
class Config:
    voices: dict[str, Voice] = field(default_factory=dict)
    aliases: dict[str, str] = field(default_factory=dict)
    leak: re.Pattern | None = None
    window: int = 16


def parse_config(data: dict | None) -> Config:
    """Validate the `voice:` mapping of config/voice.yaml."""
    section = (data or {}).get('voice') or {}
    if not isinstance(section, dict) or set(section) - TOP_KEYS:
        raise VoiceConfigError(f'voice: must be a mapping with keys from {sorted(TOP_KEYS)}')
    cfg = Config()
    for name, rules in (section.get('characters') or {}).items():
        rules = rules or {}
        if not isinstance(rules, dict) or set(rules) - RULE_KEYS:
            raise VoiceConfigError(f'{name}: rules must be a mapping with keys from {sorted(RULE_KEYS)}')
        v = Voice(marker=rules.get('marker'), no_marker=bool(rules.get('no_marker', False)),
                  swears=bool(rules.get('swears', True)), banned=list(rules.get('banned_phrases') or []))
        if v.marker and v.no_marker:
            raise VoiceConfigError(f'{name}: marker and no_marker conflict')
        if v.marker is not None and not isinstance(v.marker, str):
            raise VoiceConfigError(f'{name}: marker must be text')
        if not all(isinstance(p, str) and p.strip() for p in v.banned):
            raise VoiceConfigError(f'{name}: banned_phrases must be non-empty text')
        cfg.voices[str(name)] = v
    aliases = section.get('aliases') or {}
    if not isinstance(aliases, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in aliases.items()):
        raise VoiceConfigError('aliases must map text to text')
    cfg.aliases = dict(aliases)
    terms = section.get('leak_terms') or []
    if not isinstance(terms, list) or not all(isinstance(t, str) and t.strip() for t in terms):
        raise VoiceConfigError('leak_terms must be a list of non-empty text')
    if terms:
        cfg.leak = re.compile(r'(?<!\w)(' + '|'.join(re.escape(t) for t in sorted(terms, key=len, reverse=True)) + r')(?!\w)', re.I)
    window = section.get('alias_scene_window', 16)
    if not isinstance(window, int) or isinstance(window, bool) or window < 0:
        raise VoiceConfigError('alias_scene_window must be a non-negative integer')
    cfg.window = window
    return cfg


def load_config(path: Path) -> Config:
    if yaml is None:
        raise VoiceConfigError('PyYAML is required to read config/voice.yaml (pip install pyyaml)')
    try:
        return parse_config(yaml.safe_load(path.read_text(encoding='utf-8')))
    except (OSError, yaml.YAMLError) as exc:
        raise VoiceConfigError(f'cannot read {path}: {exc}') from exc


def read_messages(paths: list[Path]) -> list[tuple[int, bool, str]]:
    """(number, is_owner, text) for every message, in file order."""
    out: list[tuple[int, bool, str]] = []
    for path in paths:
        text = path.read_text(encoding='utf-8')
        header = HEADER_START.search(text[:2000])
        n = int(header.group(1)) if header else (out[-1][0] + 1 if out else 1)
        marks = list(ROLE.finditer(text))
        for i, m in enumerate(marks):
            body = text[m.end():marks[i + 1].start() if i + 1 < len(marks) else len(text)]
            body = re.sub(r'\n---\s*$', '', body.strip()).strip()
            out.append((n, (m.group(1) or m.group(2)) in USER_ROLES, body))
            n += 1
    return out


def dialogue(messages, aliases) -> list[Line]:
    lines: list[Line] = []
    for n, owner, body in messages:
        if owner:
            continue
        for raw in body.splitlines():
            raw = raw.strip()
            c = CHANNEL.match(raw)
            if c:
                said = c.group(2).strip()
                lines.append(Line(n, aliases.get(said, said), said, c.group(3), c.group(1) or ''))
                continue
            s = SPOKEN.match(raw)
            if s and not s.group(1).lower().startswith(('note', 'system')):
                said = s.group(1)
                lines.append(Line(n, aliases.get(said, said), said, s.group(2), None))
    return lines


def lint(messages, cfg: Config, *, repeat_words=6):
    findings: list[dict] = []

    def add(kind, msg, speaker, detail):
        findings.append({'check': kind, 'msg': msg, 'speaker': speaker, 'detail': detail})

    lines = dialogue(messages, cfg.aliases)
    # An alias scene runs from a message that uses an alias until `window` messages pass without one.
    marks = [n for n, _, body in messages if any(re.search(r'(?<!\w)' + re.escape(a) + r'(?!\w)', body) for a in cfg.aliases)]

    def alias_scene(n):
        return any(0 <= n - m <= cfg.window for m in marks)

    for ln in lines:
        voice = cfg.voices.get(ln.speaker)
        if ln.marker is not None and voice:
            if voice.marker and ln.marker != voice.marker:
                add('marker', ln.msg, ln.speaker, f'{ln.marker or "no icon"} for {ln.said_as}; config says {voice.marker}')
            elif voice.no_marker and ln.marker:
                add('marker', ln.msg, ln.speaker, f'{ln.marker} for {ln.said_as}; no icon is established')
        if ln.marker is None and cfg.leak and alias_scene(ln.msg):
            for m in cfg.leak.finditer(ln.text):
                add('alias_leak', ln.msg, ln.speaker, f'"{m.group(0)}" said aloud in a scene using aliases')
        if voice:
            for phrase in voice.banned:
                if re.search(r'(?<!\w)' + re.escape(phrase) + r'(?!\w)', ln.text, re.I):
                    add('lexicon', ln.msg, ln.speaker, f'uses banned phrase "{phrase}"')
            if not voice.swears and SWEAR.search(ln.text):
                add('profanity', ln.msg, ln.speaker, f'swears ("{SWEAR.search(ln.text).group(0)}"); config says swears: false')

    seen: dict[tuple[str, str], list[tuple[int, str]]] = defaultdict(list)
    for ln in lines:
        key = re.sub(r'[^\w ]', '', ln.text.lower()).strip()
        if len(key.split()) >= repeat_words:
            seen[(ln.speaker, key)].append((ln.msg, ln.text))
    for (speaker, _), hits in seen.items():
        if len({m for m, _ in hits}) > 1:
            add('repeat', hits[1][0], speaker, f'"{hits[0][1]}" also at #{hits[0][0]}')

    for n, owner, body in messages:
        if owner:
            notes = [re.sub(r'\s+', ' ', o).strip() for o in OOC.findall(body)]
            if notes:
                add('ooc', n, 'owner', ' | '.join(notes)[:200])
    return findings, Counter(ln.speaker for ln in lines)


def collect(targets: list[str]) -> list[Path]:
    files: list[Path] = []
    for t in targets:
        p = Path(t)
        files.extend(sorted(f for f in p.glob('*.md') if f.name != 'README.md') if p.is_dir() else [p])
    return files


def groups(files: list[Path]) -> dict[str, list[Path]]:
    """Split files into chats: the parts of one export (``…_part-NNN-of-NNN.md``), or the shards of one package, belong together."""
    out: dict[str, list[Path]] = {}
    for f in files:
        m = re.match(r'(.+)_part-\d+-of-\d+\.md$', f.name)
        key = m.group(1) if m else f.parent.name if f.name.startswith('shard-') else f.stem
        out.setdefault(key, []).append(f)
    return out


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('paths', nargs='+', help='transcript files or directories, read in order as one chat')
    parser.add_argument('--root', default=Path(__file__).resolve().parents[2], type=Path, help='repository root')
    parser.add_argument('--voice-file', type=Path, help='default: <root>/config/voice.yaml')
    parser.add_argument('--json', action='store_true')
    parser.add_argument('--strict', action='store_true', help='exit 1 when anything other than ooc is found')
    args = parser.parse_args(argv)

    try:
        cfg = load_config(args.voice_file or args.root / 'config/voice.yaml')
    except VoiceConfigError as exc:
        print(f'ERROR: {exc}', file=sys.stderr)
        return 2
    report, failed = [], False
    for name, files in groups(collect(args.paths)).items():
        findings, counts = lint(read_messages(files), cfg)
        failed |= any(f['check'] != 'ooc' for f in findings)
        report.append({'chat': name, 'files': [str(f) for f in files], 'findings': findings, 'lines': dict(counts)})
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
    else:
        for chat in report:
            by_kind = Counter(f['check'] for f in chat['findings'])
            top = sorted(chat['lines'].items(), key=lambda kv: -kv[1])[:8]
            print(f"## {chat['chat']} ({len(chat['files'])} file(s))")
            print('lines by speaker: ' + ', '.join(f'{k} {v}' for k, v in top))
            for f in chat['findings']:
                print(f"{f['check']:10} #{f['msg']:<5} {f['speaker']}: {f['detail']}")
            print('summary: ' + (', '.join(f'{k} {v}' for k, v in sorted(by_kind.items())) or 'no findings') + '\n')
        if not report:
            print('no transcripts found')
    return 1 if args.strict and failed else 0


if __name__ == '__main__':
    sys.exit(main())
