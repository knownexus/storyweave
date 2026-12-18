import importlib.util
import tempfile
import unittest
from pathlib import Path

MODULE = Path(__file__).with_name('audit_sample.py')
spec = importlib.util.spec_from_file_location('audit_sample', MODULE)
au = importlib.util.module_from_spec(spec)
spec.loader.exec_module(au)

LEDGER = ("| ID | T | M | Tier | Tr | Where | Retrieved |\n|---|---|---|---|---|---|---|\n"
          "| S-book | The Book | Novel | 1 | x | reference/book.txt | 2026-12-17 |\n")


class AuditSampleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / 'reference').mkdir()
        (self.root / 'reference/SOURCES.md').write_text(LEDGER, encoding='utf-8')
        (self.root / 'canons/MAIN').mkdir(parents=True)
        lines = [f"- Fact {i}. [SRC S-book Ch{i}; in-universe]" for i in range(1, 6)] + ["- Invented. [STORY]", "Prose [SRC S-book Ch9]"]
        (self.root / 'canons/MAIN/01_Character_Bible.md').write_text("\n".join(lines) + "\n", encoding='utf-8')

    def test_collects_only_cited_bullets_and_strips_qualifier(self):
        items = au.collect(self.root, 'MAIN', ['01_Character_Bible.md'])
        self.assertEqual(len(items), 5)
        self.assertEqual(items[0][3:], ('S-book', 'Ch1'))

    def test_packet_has_source_details_and_is_seed_stable(self):
        a = au.packet(self.root, 'MAIN', ['01_Character_Bible.md'], 3, 7)
        b = au.packet(self.root, 'MAIN', ['01_Character_Bible.md'], 3, 7)
        self.assertEqual(a, b)
        self.assertIn('3 of 5 cited lines', a)
        self.assertIn('reference/book.txt', a)
        self.assertIn('The Book', a)

    def test_no_citations(self):
        self.assertEqual(au.packet(self.root, 'MAIN', ['missing.md'], 3, 1), 'No cited lines found.')


if __name__ == '__main__':
    unittest.main()
