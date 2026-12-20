"""tests/fixtures/example-repo is the copy of the EXAMPLE canon that the server and validator tests use.

It ships with the framework (update_framework.py copies tests/, not canons/), so those tests still
run in a story repo that has deleted canons/EXAMPLE. Where canons/EXAMPLE exists, the two must match.
"""
import unittest
from pathlib import Path

try:
    import yaml
except ImportError:
    yaml = None

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / 'tests/fixtures/example-repo'
LIVE = ROOT / 'canons/EXAMPLE'


def tree(base):
    return {p.relative_to(base).as_posix(): p.read_bytes()
            for p in sorted(base.rglob('*')) if p.is_file() and '__pycache__' not in p.parts}


class ExampleFixtureTests(unittest.TestCase):
    def test_fixture_has_the_example_canon(self):
        self.assertIn('00_CURRENT_STATE.md', tree(FIXTURE / 'canons/EXAMPLE'))

    @unittest.skipUnless(LIVE.is_dir(), 'canons/EXAMPLE was deleted; the fixture stands alone')
    def test_fixture_matches_canons_example(self):
        live, fixture = tree(LIVE), tree(FIXTURE / 'canons/EXAMPLE')
        self.assertEqual(sorted(live), sorted(fixture), 'files differ: copy canons/EXAMPLE into the fixture')
        for rel in live:
            self.assertEqual(live[rel], fixture[rel], f'{rel} differs: copy canons/EXAMPLE into the fixture')

    @unittest.skipIf(yaml is None, 'PyYAML not installed')
    def test_fixture_registry_matches_the_repo_registry_entry(self):
        fixture = yaml.safe_load((FIXTURE / 'control/branch_registry.yaml').read_text())['branches']
        self.assertEqual(fixture['EXAMPLE']['path'], 'canons/EXAMPLE')
        live = yaml.safe_load((ROOT / 'control/branch_registry.yaml').read_text())['branches']
        if 'EXAMPLE' in live:
            self.assertEqual(live['EXAMPLE'], fixture['EXAMPLE'])


if __name__ == '__main__':
    unittest.main()
