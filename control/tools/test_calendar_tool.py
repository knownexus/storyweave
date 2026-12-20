import importlib.util
import tempfile
import unittest
from pathlib import Path

MODULE = Path(__file__).with_name('calendar_tool.py')
spec = importlib.util.spec_from_file_location('calendar_tool', MODULE)
ct = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ct)

# Parity fixture: the 360-day, era/zone calendar of the story Storyweave was derived from.
LEGACY = {'era': '93rd era', 'zone': 'MST', 'days_per_year': 360}


class CalendarTests(unittest.TestCase):
    def setUp(self):
        self.cal = ct.Calendar(LEGACY)

    def test_epoch_is_year_1_day_1(self):
        self.assertEqual(self.cal.to_date(0), (1, 1))
        self.assertEqual(self.cal.to_elapsed(1, 1), 0)

    def test_year_rolls_after_days_per_year(self):
        self.assertEqual(self.cal.to_date(359), (1, 360))
        self.assertEqual(self.cal.to_date(360), (2, 1))
        self.assertEqual(ct.Calendar({'days_per_year': 365}).to_date(365), (2, 1))

    def test_round_trip(self):
        for elapsed in (0, 1, 338, 5680, 6228, 12345):
            self.assertEqual(self.cal.to_elapsed(*self.cal.to_date(elapsed)), elapsed)

    def test_parse_and_format_match_legacy_output(self):
        y, d, t = self.cal.parse('93rd era, Year 1, Day 339, 18:00 MST')
        self.assertEqual((y, d, t), (1, 339, '18:00'))
        self.assertEqual(self.cal.fmt(y, d, t), '93rd era, Year 1, Day 339, 18:00 MST')
        self.assertEqual(self.cal.fmt(18, 109), '93rd era, Year 18, Day 109')

    def test_invalid_dates_rejected(self):
        for bad in ('Year 1, Day 361', 'Year 0, Day 5', 'Year 2, Day 3, 25:00 MST', 'no date'):
            with self.assertRaises(ct.CalendarError):
                self.cal.parse(bad)

    def test_state_check_legacy_rules(self):
        self.assertEqual(self.cal.check_state('**Time:** 93rd era, Year 18, Day 109, about 20:00 MST — dinner\n'), [])
        self.assertTrue(self.cal.check_state('**Time:** evening\n'))
        self.assertTrue(self.cal.check_state('no time line\n'))
        self.assertTrue(self.cal.check_state('**Time:** Year 18, Day 109, 20:00 MST\n'))  # era missing
        self.assertTrue(self.cal.check_state('**Time:** 93rd era, Year 18, Day 109\n'))  # zone/time missing

    def test_unpopulated_time_line_passes(self):
        self.assertEqual(self.cal.check_state('**Time:** TODO (format per config)\n'), [])

    def test_plain_calendar_has_no_era_or_zone(self):
        cal = ct.Calendar({})
        self.assertEqual(cal.fmt(3, 4), 'Year 3, Day 4')
        self.assertEqual(cal.fmt(3, 4, '09:30'), 'Year 3, Day 4, 09:30')
        self.assertEqual(cal.check_state('**Time:** Year 3, Day 4, 09:30 — morning\n'), [])

    def test_custom_words(self):
        cal = ct.Calendar({'year_word': 'Cycle', 'day_word': 'Sun', 'days_per_year': 10})
        self.assertEqual(cal.parse('Cycle 2, Sun 10')[:2], (2, 10))
        with self.assertRaises(ct.CalendarError):
            cal.parse('Cycle 2, Sun 11')

    def test_bad_config_rejected(self):
        for bad in ({'days_per_year': 0}, {'days_per_year': True}, {'era': ''}, {'zone': 'A,B'},
                    {'year_word': 'Day'}, {'year_word': 'Y3'}, {'bogus': 1}):
            with self.assertRaises(ct.CalendarError, msg=bad):
                ct.Calendar(bad)

    def test_load_reads_config_file(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / 'config').mkdir()
            (Path(d) / 'config/calendar.yaml').write_text('calendar:\n  era: Third Age\n  days_per_year: 12\n')
            cal = ct.Calendar.load(Path(d))
            self.assertEqual(cal.fmt(2, 5), 'Third Age, Year 2, Day 5')
            self.assertEqual(ct.Calendar.load(Path(d) / 'missing').days, 360)


class BeforeEraTests(unittest.TestCase):
    """Years before Year 1 count down under `before_era` (BC, BBY); days still run forward within a year."""

    def setUp(self):
        self.ad = ct.Calendar({'era': 'AD', 'before_era': 'BC', 'days_per_year': 365})
        self.sw = ct.Calendar({'era': 'ABY', 'before_era': 'BBY', 'year_zero': True, 'days_per_year': 368})

    def test_day_before_epoch_is_last_day_of_1_before(self):
        self.assertEqual(self.ad.to_date(-1), (-1, 365))
        self.assertEqual(self.ad.to_date(-365), (-1, 1))
        self.assertEqual(self.ad.to_date(-366), (-2, 365))
        self.assertEqual(self.ad.fmt(*self.ad.to_date(-1)), 'BC, Year 1, Day 365')

    def test_forward_years_unchanged(self):
        self.assertEqual(self.ad.to_date(0), (1, 1))
        self.assertEqual(self.ad.fmt(1, 1, '09:00'), 'AD, Year 1, Day 1, 09:00')

    def test_year_zero_sits_between_the_eras(self):
        self.assertEqual(self.sw.to_date(-1), (0, 368))
        self.assertEqual(self.sw.to_date(-368), (0, 1))
        self.assertEqual(self.sw.to_date(-369), (-1, 368))
        self.assertEqual(self.sw.fmt(0, 35), 'BBY, Year 0, Day 35')
        self.assertEqual(self.sw.fmt(-19, 1), 'BBY, Year 19, Day 1')

    def test_round_trip_across_epoch(self):
        for cal in (self.ad, self.sw):
            for elapsed in range(-800, 800, 7):
                self.assertEqual(cal.to_elapsed(*cal.to_date(elapsed)), elapsed, msg=elapsed)

    def test_parse_reads_the_era(self):
        self.assertEqual(self.ad.parse('BC, Year 44, Day 74'), (-44, 74, None))
        self.assertEqual(self.ad.parse('AD, Year 44, Day 74, 12:00'), (44, 74, '12:00'))
        self.assertEqual(self.sw.parse('BBY, Year 0, Day 35')[:2], (0, 35))
        self.assertEqual(self.sw.parse('ABY, Year 0, Day 35')[:2], (0, 35))  # 0 BBY and 0 ABY are one year

    def test_parse_rejects_bad_years(self):
        for bad in ('Year 44, Day 74',          # which era?
                    'BC, Year 0, Day 1',        # no year 0 unless year_zero
                    'AD, Year 0, Day 1'):
            with self.assertRaises(ct.CalendarError, msg=bad):
                self.ad.parse(bad)

    def test_year_numbers_count_down_toward_the_epoch(self):
        # 2 BC, Day 1 + 365 days = 1 BC, Day 1; + 365 more = AD 1, Day 1
        e = self.ad.to_elapsed(-2, 1)
        self.assertEqual(self.ad.to_date(e + 365), (-1, 1))
        self.assertEqual(self.ad.to_date(e + 730), (1, 1))

    def test_state_check_accepts_either_era(self):
        self.assertEqual(self.ad.check_state('**Time:** BC, Year 44, Day 74 — the Ides\n'), [])
        self.assertEqual(self.ad.check_state('**Time:** AD, Year 9, Day 250\n'), [])
        self.assertTrue(self.ad.check_state('**Time:** Year 9, Day 250\n'))

    def test_one_sided_calendar_still_refuses_before_epoch(self):
        with self.assertRaises(ct.CalendarError):
            ct.Calendar({}).to_date(-1)
        with self.assertRaises(ct.CalendarError):
            ct.Calendar({}).to_elapsed(0, 1)

    def test_bad_before_era_config_rejected(self):
        for bad in ({'before_era': 'BC'},                       # needs era
                    {'era': 'AD', 'before_era': 'AD'},
                    {'era': 'AD', 'before_era': 'B,C'},
                    {'year_zero': True},                         # needs before_era
                    {'era': 'AD', 'before_era': 'BC', 'year_zero': 'yes'}):
            with self.assertRaises(ct.CalendarError, msg=bad):
                ct.Calendar(bad)


if __name__ == '__main__':
    unittest.main()
