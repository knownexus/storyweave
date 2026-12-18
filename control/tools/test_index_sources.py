import importlib.util
import tempfile
import unittest
from pathlib import Path

MODULE = Path(__file__).with_name('index_sources.py')
spec = importlib.util.spec_from_file_location('index_sources', MODULE)
ix = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ix)
cst = ix.cst


class IndexSourcesTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / 'repo'
        self.src = Path(tmp.name) / 'books'
        self.root.mkdir()
        (self.src / 'sub').mkdir(parents=True)
        (self.src / 'The_Fellowship.txt').write_text('Chapter 1', encoding='utf-8')
        (self.src / 'sub/The Fellowship.md').write_text('x', encoding='utf-8')
        (self.src / 'notes.pdf').write_bytes(b'%PDF')
        (self.src / '.hidden.txt').write_text('no', encoding='utf-8')

    def run_main(self, *extra):
        return ix.main([str(self.src), '--root', str(self.root), *extra])

    def test_dry_run_writes_nothing(self):
        self.assertEqual(self.run_main(), 0)
        self.assertFalse((self.root / 'reference/SOURCES.md').exists())

    def test_write_creates_ledger_with_unique_ids_and_blank_tier(self):
        self.assertEqual(self.run_main('--write'), 0)
        text = (self.root / 'reference/SOURCES.md').read_text(encoding='utf-8')
        rows = [c for _, c in cst.ledger_rows(text)]
        self.assertEqual(len(rows), 3)
        self.assertEqual(len({r[0] for r in rows}), 3)
        self.assertTrue(all(r[3] == '' for r in rows))
        self.assertNotIn('hidden', text)
        _, errors = cst.parse_ledger(text)
        self.assertEqual(len(errors), 3)  # blank tiers are flagged until filled in

    def test_rerun_appends_only_new_files_and_keeps_existing_rows(self):
        self.run_main('--write')
        ledger = self.root / 'reference/SOURCES.md'
        edited = ledger.read_text(encoding='utf-8').replace('|  |  |', '| 1 | Events |', 1)
        ledger.write_text(edited, encoding='utf-8')
        (self.src / 'extra.txt').write_text('y', encoding='utf-8')
        self.run_main('--write')
        text = ledger.read_text(encoding='utf-8')
        self.assertIn('| 1 | Events |', text)
        self.assertEqual(len(list(cst.ledger_rows(text))), 4)

    def test_where_resolves_for_location_check(self):
        self.run_main('--write')
        where = cst.parse_where((self.root / 'reference/SOURCES.md').read_text(encoding='utf-8'))
        texts = cst.load_source_texts(self.root, where)
        self.assertEqual(len(texts), 2)  # two text files, the PDF is not loaded

    def test_missing_directory_is_error(self):
        self.assertEqual(ix.main([str(self.src / 'nope'), '--root', str(self.root)]), 2)


if __name__ == '__main__':
    unittest.main()
