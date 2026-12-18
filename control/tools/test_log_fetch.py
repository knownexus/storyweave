import importlib.util
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

MODULE = Path(__file__).with_name('log_fetch.py')
spec = importlib.util.spec_from_file_location('log_fetch', MODULE)
lf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lf)

NOW = datetime(2026, 12, 17, 9, 30, tzinfo=timezone.utc)


class LogFetchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / 'story.yaml').write_text('story: {}\n', encoding='utf-8')
        (self.root / 'canons/MAIN').mkdir(parents=True)
        self.log = self.root / 'reference/FETCH_LOG.jsonl'

    def payload(self, **kw):
        base = {'tool_name': 'WebFetch', 'tool_input': {'url': 'https://example.org/a', 'prompt': 'secret question'},
                'cwd': str(self.root / 'canons/MAIN'), 'session_id': 's1'}
        base.update(kw)
        return base

    def test_logs_url_found_by_walking_up_to_story_yaml(self):
        self.assertTrue(lf.handle(self.payload(), now=NOW))
        rec = json.loads(self.log.read_text(encoding='utf-8'))
        self.assertEqual(rec, {'ts': '2026-12-17T09:30:00Z', 'tool': 'WebFetch', 'url': 'https://example.org/a', 'session': 's1'})

    def test_prompt_is_never_logged(self):
        lf.handle(self.payload(), now=NOW)
        self.assertNotIn('secret question', self.log.read_text(encoding='utf-8'))

    def test_appends(self):
        lf.handle(self.payload(), now=NOW)
        lf.handle(self.payload(tool_input={'url': 'https://example.org/b'}), now=NOW)
        self.assertEqual(len(self.log.read_text(encoding='utf-8').splitlines()), 2)

    def test_ignores_other_tools_bad_input_and_non_storyweave_dirs(self):
        self.assertFalse(lf.handle(self.payload(tool_name='WebSearch')))
        self.assertFalse(lf.handle(self.payload(tool_input={'url': 'file:///etc/passwd'})))
        self.assertFalse(lf.handle(self.payload(tool_input='nope')))
        self.assertFalse(lf.handle('nope'))
        with tempfile.TemporaryDirectory() as other:
            self.assertFalse(lf.handle(self.payload(cwd=other)))
        self.assertFalse(self.log.exists())

    def test_falls_back_to_project_dir(self):
        p = self.payload()
        del p['cwd']
        self.assertTrue(lf.handle(p, fallback_dir=str(self.root), now=NOW))


if __name__ == '__main__':
    unittest.main()
