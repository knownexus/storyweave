import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/init_canon.py'


class InitCanonTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        shutil.copytree(ROOT / 'templates', self.tmp / 'templates')
        (self.tmp / 'control').mkdir()
        (self.tmp / 'control/branch_registry.yaml').write_text(
            'project: T\nprimary: MAIN\nbranches:\n  MAIN:\n    path: canons/MAIN\n    prefix: MN\n')

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def run_init(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *args, '--root', str(self.tmp)], capture_output=True, text=True)

    def test_renders_and_registers_new_canon(self):
        r = self.run_init('ALT', '--prefix', 'AL')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('registered', r.stdout)
        state = (self.tmp / 'canons/ALT/00_CURRENT_STATE.md').read_text()
        self.assertIn('# ALT — 00_CURRENT_STATE', state)
        self.assertIn('TX-AL-YYYYMMDD-001', state)
        self.assertNotIn('{{', state)
        reg = (self.tmp / 'control/branch_registry.yaml').read_text()
        self.assertIn('  ALT:\n    path: canons/ALT\n    prefix: AL\n', reg)
        self.assertIn('capture_root: canons/ALT/transcripts/live/captures', reg)

    def test_is_idempotent_and_never_overwrites(self):
        self.run_init('ALT', '--prefix', 'AL')
        marker = self.tmp / 'canons/ALT/01_Character_Bible.md'
        marker.write_text('mine')
        r = self.run_init('ALT', '--prefix', 'AL')
        self.assertIn('wrote 0', r.stdout)
        self.assertIn('already registered', r.stdout)
        self.assertEqual(marker.read_text(), 'mine')
        self.assertEqual((self.tmp / 'control/branch_registry.yaml').read_text().count('  ALT:'), 1)

    def test_rejects_bad_ids(self):
        self.assertNotEqual(self.run_init('lower').returncode, 0)
        self.assertNotEqual(self.run_init('OK', '--prefix', 'a-b').returncode, 0)


if __name__ == '__main__':
    unittest.main()
