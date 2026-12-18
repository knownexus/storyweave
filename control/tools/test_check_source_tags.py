import importlib.util
import tempfile
import unittest
from pathlib import Path

MODULE = Path(__file__).with_name('check_source_tags.py')
spec = importlib.util.spec_from_file_location('check_source_tags', MODULE)
cst = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cst)

LEDGER = """| ID | Title | Medium | Tier | Trusted for |
|---|---|---|---|---|
| `S-book` | The Book | Novel | 1 | Events |
| S-film | The Film | Film | 3 | Looks |
"""


class ParseLedgerTests(unittest.TestCase):
    def test_reads_ids_and_tiers_skipping_header(self):
        sources, errors = cst.parse_ledger(LEDGER)
        self.assertEqual(sources, {'S-book': '1', 'S-film': '3'})
        self.assertEqual(errors, [])

    def test_bad_tier_and_duplicate_reported(self):
        _, errors = cst.parse_ledger(LEDGER + "| S-book | Again | Novel | high | x |\n")
        self.assertEqual(len(errors), 2)


class CheckTextTests(unittest.TestCase):
    SOURCES = {'S-book': '1'}

    def run_text(self, text):
        return cst.check_text('f.md', text, self.SOURCES)

    def test_tagged_lines_pass(self):
        e, w, c = self.run_text("- Fact. [SRC S-book Ch1]\n- Invented. [STORY]\n")
        self.assertEqual((e, w, c), ([], [], {'S-book'}))

    def test_untagged_bullet_is_error_but_prose_and_headings_ignored(self):
        e, _, _ = self.run_text("# Title\nSome prose.\n- Untagged fact\n")
        self.assertEqual(len(e), 1)
        self.assertIn('f.md:3', e[0])

    def test_unknown_id_and_missing_location(self):
        e, _, _ = self.run_text("- A [SRC S-nope Ch1]\n- B [SRC S-book]\n")
        self.assertEqual(len(e), 2)

    def test_qualifiers_are_allowed_and_not_part_of_the_location(self):
        e, w, _ = self.run_text("- A [SRC S-book Ch1; in-universe]\n- B [SRC S-book Ch2; author; disputed]\n")
        self.assertEqual((e, w), ([], []))

    def test_unknown_qualifier_warns_and_bare_qualifier_still_needs_location(self):
        e, w, _ = self.run_text("- A [SRC S-book Ch1; rumour]\n- B [SRC S-book ; in-universe]\n")
        self.assertEqual(len(w), 1)
        self.assertEqual(len(e), 1)

    def test_unverified_is_warning_only(self):
        e, w, _ = self.run_text("- Maybe. [UNVERIFIED]\n")
        self.assertEqual((e, len(w)), ([], 1))

    def test_fenced_blocks_ignored(self):
        e, _, _ = self.run_text("```\n- example untagged\n```\n")
        self.assertEqual(e, [])


BOOK = """BOOK ONE

Chapter IX
At the Sign of the Prancing Pony
Some text.
"""


class LocateTests(unittest.TestCase):
    def test_chapter_forms_match_digit_roman_and_word(self):
        self.assertIsNone(cst.locate('Ch9', BOOK))
        self.assertIsNone(cst.locate('Chapter 9', BOOK))
        self.assertIn('not found', cst.locate('Ch10', BOOK))

    def test_book_number_matches_spelled_word(self):
        self.assertIsNone(cst.locate('Bk1 Ch9', BOOK))
        self.assertIn('Bk2', cst.locate('Bk2 Ch9', BOOK))

    def test_heading_text_and_pages(self):
        self.assertIsNone(cst.locate('Prancing Pony', BOOK))
        self.assertIn('not found', cst.locate('Rivendell', BOOK))
        self.assertIsNone(cst.locate('p. 214', BOOK))

    def test_roman_helpers(self):
        self.assertEqual(cst.roman(9), 'ix')
        self.assertEqual(cst.to_int('XIV'), 14)


class LocationCheckTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / 'reference').mkdir()
        (self.root / 'reference/book.txt').write_text(BOOK, encoding='utf-8')
        (self.root / 'reference/SOURCES.md').write_text(
            "| ID | T | M | Tier | Trusted | Where | Retrieved |\n|---|---|---|---|---|---|---|\n"
            "| S-book | B | Novel | 1 | x | reference/book.txt | 2026-12-17 |\n"
            "| S-pdf | P | PDF | 1 | x | reference/book.pdf | 2026-12-17 |\n", encoding='utf-8')
        (self.root / 'canons/MAIN').mkdir(parents=True)

    def run_bible(self, text, **kw):
        (self.root / 'canons/MAIN/01_Character_Bible.md').write_text(text, encoding='utf-8')
        return cst.check_canon(self.root, 'MAIN', ['01_Character_Bible.md'], **kw)

    def test_missing_location_warns_not_errors(self):
        errors, warnings = self.run_bible("- A [SRC S-book Ch9]\n- B [SRC S-book Ch44]\n- C [SRC S-pdf Ch99]\n")
        self.assertEqual(errors, [])
        self.assertEqual([w for w in warnings if 'Ch44' in w and ':2:' in w].__len__(), 1)
        self.assertFalse([w for w in warnings if 'Ch99' in w or ':1:' in w])

    def test_can_be_disabled(self):
        _, warnings = self.run_bible("- B [SRC S-book Ch44]\n", locations=False)
        self.assertFalse([w for w in warnings if 'Ch44' in w])


class FetchLogTests(unittest.TestCase):
    URL_ROW = "| S-web | Page | Web | 2 | x | https://example.org/Book/ | %s |\n"
    HEAD = "| ID | T | M | Tier | Trusted | Where | Retrieved |\n|---|---|---|---|---|---|---|\n"

    def test_normalize_url(self):
        a = cst.normalize_url('HTTPS://www.Example.org/Book/#ch2')
        self.assertEqual(a, cst.normalize_url('https://example.org/Book'))

    def test_fetched_row_needs_log_entry(self):
        errors = cst.check_retrieval(self.HEAD + self.URL_ROW % '2026-12-17', set())
        self.assertEqual(len(errors), 1)
        self.assertIn('FETCH_LOG', errors[0])

    def test_logged_url_passes_even_with_trailing_slash_and_www(self):
        logged = {cst.normalize_url('https://www.example.org/Book')}
        self.assertEqual(cst.check_retrieval(self.HEAD + self.URL_ROW % '2026-12-17', logged), [])

    def test_manual_and_unverified_need_no_log(self):
        for value in ('manual 2026-12-17', 'unverified'):
            self.assertEqual(cst.check_retrieval(self.HEAD + self.URL_ROW % value, set()), [])

    def test_bad_retrieved_value_is_error(self):
        errors = cst.check_retrieval(self.HEAD + self.URL_ROW % 'fetched', set())
        self.assertEqual(len(errors), 1)

    def test_log_disabled_skips_url_check_and_non_urls_exempt(self):
        self.assertEqual(cst.check_retrieval(self.HEAD + self.URL_ROW % '2026-12-17', None), [])
        local = self.HEAD + "| S-f | F | Text | 1 | x | reference/f.txt | 2026-12-17 |\n"
        self.assertEqual(cst.check_retrieval(local, set()), [])

    def test_load_fetch_log_ignores_bad_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'reference').mkdir()
            (root / 'reference/FETCH_LOG.jsonl').write_text('{"url": "https://a.org/x"}\nnot json\n[1]\n', encoding='utf-8')
            self.assertEqual(cst.load_fetch_log(root), {'https://a.org/x'})
            self.assertEqual(cst.load_fetch_log(root / 'missing'), set())

    def test_unverified_cited_source_warns_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'reference').mkdir()
            (root / 'reference/SOURCES.md').write_text(self.HEAD + self.URL_ROW % 'unverified', encoding='utf-8')
            (root / 'canons/MAIN').mkdir(parents=True)
            (root / 'canons/MAIN/01_Character_Bible.md').write_text('- Fact. [SRC S-web Ch1]\n', encoding='utf-8')
            errors, warnings = cst.check_canon(root, 'MAIN', ['01_Character_Bible.md'])
            self.assertEqual(errors, [])
            self.assertTrue([w for w in warnings if 'unverified' in w])

    def test_false_fetch_claim_fails_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'reference').mkdir()
            (root / 'reference/SOURCES.md').write_text(self.HEAD + self.URL_ROW % '2026-12-17', encoding='utf-8')
            (root / 'canons/MAIN').mkdir(parents=True)
            (root / 'canons/MAIN/01_Character_Bible.md').write_text('- Fact. [SRC S-web Ch1]\n', encoding='utf-8')
            errors, _ = cst.check_canon(root, 'MAIN', ['01_Character_Bible.md'])
            self.assertEqual(len(errors), 1)
            errors, _ = cst.check_canon(root, 'MAIN', ['01_Character_Bible.md'], fetch_log=False)
            self.assertEqual(errors, [])


class CheckCanonTests(unittest.TestCase):
    def make(self, ledger, bible):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / 'reference').mkdir()
        if ledger is not None:
            (root / 'reference/SOURCES.md').write_text(ledger, encoding='utf-8')
        (root / 'canons/MAIN').mkdir(parents=True)
        (root / 'canons/MAIN/01_Character_Bible.md').write_text(bible, encoding='utf-8')
        return root

    def test_missing_ledger_is_error(self):
        root = self.make(None, "- x [STORY]\n")
        errors, _ = cst.check_canon(root, 'MAIN', ['01_Character_Bible.md'])
        self.assertTrue(errors)

    def test_clean_canon_and_uncited_source_warning(self):
        root = self.make(LEDGER, "- Fact. [SRC S-book Ch1]\n")
        errors, warnings = cst.check_canon(root, 'MAIN', ['01_Character_Bible.md'])
        self.assertEqual(errors, [])
        self.assertEqual(warnings, ['ledger source S-film is never cited'])

    def test_cli_exit_codes(self):
        root = self.make(LEDGER, "- untagged\n")
        self.assertEqual(cst.main(['--canon', 'MAIN', '--root', str(root), '--files', '01_Character_Bible.md']), 1)


if __name__ == '__main__':
    unittest.main()
