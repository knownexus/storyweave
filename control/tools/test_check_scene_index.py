import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TID = 'TX-EX-20260302-001'


class SceneIndexCheckTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        shutil.copytree(ROOT / 'tests/fixtures/example-repo/canons/EXAMPLE', self.root / 'canons/EXAMPLE')
        (self.root / 'control').mkdir()
        (self.root / 'control/branch_registry.yaml').write_text(
            'primary: EXAMPLE\nbranches:\n  EXAMPLE:\n    path: canons/EXAMPLE\n    prefix: EX\n')
        self.scenes = self.root / f'canons/EXAMPLE/transcripts/scenes/{TID}.md'

    def check(self, status, spans=None):
        index = self.root / 'canons/EXAMPLE/transcripts/packages.yaml'
        index.write_text(re.sub(r'semantic_index: \w+', f'semantic_index: {status}', index.read_text()))
        if spans:
            self.scenes.parent.mkdir(exist_ok=True)
            self.scenes.write_text(
                f'# x\n\nschema: storyweave-scene-index/v1\ncanon: EXAMPLE\ntranscript_id: {TID}\nmessages: 4\n'
                + ''.join(f'\n## {a:04d}-{b:04d} — t\n' for a, b in spans), encoding='utf-8')
        run = subprocess.run([sys.executable, str(ROOT / 'control/tools/check_transcript_packages.py')],
                             cwd=self.root, capture_output=True, text=True)
        return run.returncode, run.stdout

    def test_pending_without_index_and_done_with_full_index_pass(self):
        self.assertEqual(self.check('pending')[0], 0)
        self.assertEqual(self.check('done', [(1, 2), (3, 4)])[0], 0)

    def test_done_without_index_fails(self):
        self.assertIn('is missing', self.check('done')[1])

    def test_gap_and_early_stop_fail(self):
        self.assertIn('does not continue', self.check('done', [(1, 1), (3, 4)])[1])
        self.assertIn('scenes end at message 2', self.check('done', [(1, 2)])[1])

    def test_index_on_pending_package_fails(self):
        self.assertIn('not marked', self.check('pending', [(1, 4)])[1])


if __name__ == '__main__':
    unittest.main()
