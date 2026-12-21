import importlib.util
import itertools
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# From the test fixture, not canons/EXAMPLE, which a story repo may delete.
EXAMPLE_PLOT_POINTS = ROOT / 'tests/fixtures/example-repo/canons/EXAMPLE/13_PLOT_POINTS.md'
spec = importlib.util.spec_from_file_location('validate_storyweave', ROOT / 'scripts/validate_storyweave.py')
vs = importlib.util.module_from_spec(spec)
sys.modules['validate_storyweave'] = vs
spec.loader.exec_module(vs)


class ValidateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        for name in ('config', 'control', 'scripts', 'templates', 'canons', 'story.yaml'):
            src = ROOT / name
            (shutil.copytree if src.is_dir() else shutil.copy)(src, self.tmp / name)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def errors(self):
        return vs.validate(self.tmp)

    def has(self, text):
        return any(text in e for e in self.errors())

    def test_repository_is_valid(self):
        self.assertEqual(vs.validate(ROOT), [])

    def test_copy_is_valid(self):
        self.assertEqual(self.errors(), [])

    def test_second_canon_from_init_script_is_valid(self):
        subprocess.run([sys.executable, str(ROOT / 'scripts/init_canon.py'), 'ALT', '--prefix', 'AL', '--root', str(self.tmp)],
                       check=True, capture_output=True)
        self.assertEqual(self.errors(), [])

    def test_missing_canon_file_and_guard(self):
        (self.tmp / 'canons/MAIN/03_Relationship_Map.md').unlink()
        self.assertTrue(self.has('03_Relationship_Map.md is missing'))
        state = self.tmp / 'canons/MAIN/00_CURRENT_STATE.md'
        state.write_text(state.read_text().replace('MAIN persistent canon only', 'OTHER persistent canon only'))
        self.assertTrue(self.has('lacks the branch guard'))

    def test_checkpoint_must_be_in_ledger_once_real(self):
        state = self.tmp / 'canons/MAIN/00_CURRENT_STATE.md'
        ledger = self.tmp / 'canons/MAIN/11_LIVE_SESSION_LEDGER.md'
        state_text = state.read_text(encoding='utf-8')
        ledger_text = ledger.read_text(encoding='utf-8')
        header = re.compile(r'^(\*\*Current checkpoint:\*\*[ 	]*`)[^`\r\n]+(`)', re.M)

        def with_checkpoint(text, checkpoint):
            replaced, count = header.subn(
                lambda match: f'{match[1]}{checkpoint}{match[2]}', text)
            self.assertEqual(count, 1, 'expected one current checkpoint header')
            return replaced

        # Test both the checkout's actual state and an already-populated ledger.
        populated, missing = itertools.islice(
            (f'MN-CP-20990101-{n:03d}' for n in itertools.count(1)
             if f'MN-CP-20990101-{n:03d}' not in ledger_text), 2)
        for layout, start_state, start_ledger in (
            ('as checked out', state_text, ledger_text),
            ('populated', with_checkpoint(state_text, populated),
             ledger_text + f'\n## {populated}\n'),
        ):
            with self.subTest(layout=layout):
                state.write_text(start_state, encoding='utf-8')
                ledger.write_text(start_ledger, encoding='utf-8')
                self.assertEqual(self.errors(), [])
                state.write_text(with_checkpoint(start_state, missing), encoding='utf-8')
                self.assertEqual(self.errors(), [
                    f'MAIN current checkpoint {missing} is not represented in its live ledger',
                ])
                ledger.write_text(start_ledger + f'\n## {missing}\n', encoding='utf-8')
                self.assertEqual(self.errors(), [])

    def test_registry_problems(self):
        reg = self.tmp / 'control/branch_registry.yaml'
        base = reg.read_text()
        reg.write_text(base.replace('primary: MAIN', 'primary: NOPE'))
        self.assertTrue(self.has("primary 'NOPE'"))
        reg.write_text(base + '  TWO:\n    path: canons/TWO\n    prefix: MN\n')
        self.assertTrue(self.has('prefix MN is used by both'))
        self.assertTrue(self.has('canons/TWO (canon TWO) does not exist'))
        reg.write_text(base.replace('canons/MAIN/transcripts/live/captures', 'canons/ELSE/captures'))
        self.assertTrue(self.has('is outside canons/MAIN/'))

    def test_registry_prefix_tolerates_trailing_comment(self):
        reg = "primary: AA\nbranches:\n  AA:\n    path: canons/AA\n    prefix: XA   # short id\n"
        self.assertEqual(vs.parse_registry(reg)[1]['AA']['prefix'], 'XA')

    def test_bad_config_is_reported(self):
        (self.tmp / 'config/calendar.yaml').write_text('calendar:\n  days_per_year: 0\n')
        (self.tmp / 'config/voice.yaml').write_text('voice:\n  bogus: 1\n')
        self.assertTrue(self.has('config/calendar.yaml'))
        self.assertTrue(self.has('config/voice.yaml'))

    def test_startup_budget(self):
        (self.tmp / 'canons/MAIN/07_Rules_and_System_Mechanics.md').write_text('x' * (vs.STARTUP_BUDGET + 1))
        self.assertTrue(self.has('byte budget'))

    # guided mode ------------------------------------------------------------
    def set_story(self, extra):
        f = self.tmp / 'story.yaml'
        f.write_text(f.read_text() + '\n' + extra + '\n')

    def plot_file(self, canon='MAIN'):
        return self.tmp / f'canons/{canon}/13_PLOT_POINTS.md'

    def test_bad_mode_is_reported(self):
        self.set_story('mode: banana')
        self.assertTrue(self.has('mode'))

    def test_valid_guided_block(self):
        self.set_story('mode: guided\nguided:\n  pov: [Ada]\n  tense: present\n  person: first\n  passage_words: [100, 300]\n  chapter_dir: chapters')
        self.assertEqual(self.errors(), [])

    def test_bad_guided_fields(self):
        for block in ('tense: future', 'person: second', 'passage_words: [400, 150]', 'passage_words: [1]',
                      'chapter_dir: ../x', 'chapter_dir: /abs', 'chapter_dir: a//b', 'bogus: 1', 'pov: Ada',
                      'pov: ""', 'pov: 0'):
            with self.subTest(block=block):
                story = (self.tmp / 'story.yaml')
                orig = story.read_text()
                self.set_story('mode: guided\nguided:\n  ' + block)
                self.assertTrue(self.has('guided'), self.errors())
                story.write_text(orig)

    def test_chapter_dir_accepts_relative_paths(self):
        for d in ('a/b', 'my.dir'):
            with self.subTest(d=d):
                story = self.tmp / 'story.yaml'
                orig = story.read_text()
                self.set_story(f'mode: guided\nguided:\n  chapter_dir: {d}')
                self.assertEqual(self.errors(), [])
                story.write_text(orig)

    def test_guided_block_ignored_in_roleplay(self):
        self.set_story('guided:\n  tense: future')
        self.assertEqual(self.errors(), [])
        self.set_story('mode: roleplay')
        self.assertEqual(self.errors(), [])

    def test_guided_bad_block_errors_in_guided(self):
        self.set_story('mode: guided\nguided:\n  tense: future')
        self.assertTrue(self.has('guided.tense'))

    def test_plot_header_heading_is_opaque(self):
        text = (EXAMPLE_PLOT_POINTS).read_text()
        self.plot_file().write_text(text.replace('---\n\n## PP-001', '## Notes\n\nhi\n\n---\n\n## PP-001', 1))
        self.assertEqual(self.errors(), [])

    def test_plot_heading_without_entries_errors(self):
        self.plot_file().write_text('# Plot\n\n## Notes\n')
        self.assertTrue(self.has("unrecognised '## ' heading"))
        self.plot_file().write_text('# Plot\n\nno entries\n')
        self.assertEqual(self.errors(), [])

    def test_example_plot_points_are_valid(self):
        shutil.copy(EXAMPLE_PLOT_POINTS, self.plot_file())
        self.assertEqual(self.errors(), [])

    def test_plot_point_problems(self):
        text = (EXAMPLE_PLOT_POINTS).read_text()
        self.plot_file().write_text(text + '\n## PP-001 — Dup\n\n- **Type:** upcoming\n- **Status:** OPEN\n')
        self.assertTrue(self.has('duplicate plot point PP-001'))
        self.plot_file().write_text(text.replace('**Status:** OPEN', '**Status:** BOGUS', 1))
        self.assertTrue(self.has('status'))
        self.plot_file().write_text(text.replace('**Type:** upcoming', '**Type:** soon', 1))
        self.assertTrue(self.has('type'))
        self.plot_file().write_text(text.replace('**Target:** 2', '**Target:** soon', 1))
        self.assertTrue(self.has('target'))

    def chapter(self, name, front):
        d = self.tmp / 'canons/MAIN/chapters'
        d.mkdir(exist_ok=True)
        (d / name).write_text(f'---\n{front}---\n\n# Chapter\n\nText\n')

    def test_valid_chapter(self):
        self.chapter('01_start.md', 'chapter: 1\ntitle: "Start"\npov: ["Ada"]\nplot_points_advanced: []\nplot_points_resolved: []\nsaved_at: 2026-01-01T00:00:00.000Z\nrevision: 1\n')
        self.chapter('01_start.r2.md', 'chapter: 1\ntitle: "Start"\nrevision: 2\n')
        self.assertEqual(self.errors(), [])

    def test_chapter_problems(self):
        self.chapter('02_x.md', 'chapter: 3\ntitle: "X"\nrevision: 1\n')
        self.assertTrue(self.has('does not match its filename'))
        self.chapter('03_y.md', 'chapter: 3\nrevision: 1\n')
        self.assertTrue(self.has('title'))
        self.chapter('04_z.md', 'chapter: 4\ntitle: "Z"\nrevision: one\n')
        self.assertTrue(self.has('revision'))
        (self.tmp / 'canons/MAIN/chapters/05_n.md').write_text('no front matter\n')
        self.assertTrue(self.has('front matter'))

    def test_chapter_dir_follows_story_yaml(self):
        self.set_story('mode: guided\nguided:\n  chapter_dir: prose')
        d = self.tmp / 'canons/MAIN/prose'
        d.mkdir()
        (d / '01_a.md').write_text('---\nchapter: 2\ntitle: "A"\nrevision: 1\n---\n')
        self.assertTrue(self.has('does not match its filename'))


if __name__ == '__main__':
    unittest.main()
