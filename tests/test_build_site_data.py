"""Run from the project root with python -m unittest discover -s tests."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scraper import build_site_data as board


class PriceBandTests(unittest.TestCase):
    def test_only_twelve_completed_calendar_months_count(self):
        months = {
            "2025-11": 1, "2025-12": 4, "2026-01": 5, "2026-04": 6,
            "2026-05": 7, "2026-07": 8, "2026-11": 9, "2026-12": 99,
        }
        self.assertEqual(board.price_band(4, months, "2026-12-09"), ("low", 4, 9))

    def test_sparse_or_stale_year_has_no_band(self):
        sparse = {f"2026-{m:02}": 5 for m in range(7, 12)}
        sparse["2026-06"] = None
        stale = {f"2026-{m:02}": 5 for m in range(1, 7)}
        for monthly in (sparse, stale, {}):
            with self.subTest(monthly=monthly):
                self.assertEqual(board.price_band(3, monthly, "2027-01-02"),
                                 (None, None, None))

    def test_median_tie_is_typical_even_if_also_at_a_quartile(self):
        for values in ([4] * 12, [4] * 10 + [5, 6], [2, 3] + [4] * 10):
            months = {f"2026-{m:02}": v for m, v in enumerate(values, 1)}
            for price, expected in [(1, "low"), (4, "typical"), (7, "high")]:
                with self.subTest(values=values, price=price):
                    self.assertEqual(board.price_band(price, months, "2027-01-02")[0],
                                     expected)

    def test_nonpositive_baseline_is_unreliable(self):
        for price in (0, -1):
            self.assertFalse(board.change_is_trustworthy(price, price, None, None))


class ReportTests(unittest.TestCase):
    def test_prior_quote_never_qualifies_as_a_current_price(self):
        with tempfile.TemporaryDirectory() as work:
            data = Path(work)
            (data / "daily").mkdir()
            (data / "history").mkdir()
            (data / "commodity_aliases.json").write_text('{"history_to_daily":{}}')
            (data / "history/monthly_wholesale_avg.json").write_text('{"series":[]}')
            for day, price in [("2026-12-08", 40), ("2026-12-09", None)]:
                report = {
                    "market": "Macoya", "currency": "TTD", "report_date": day,
                    "previous_date": "2026-12-08" if price is None else "2026-12-07",
                    "commodities": [{
                        "commodity_id": "pimento-s", "commodity": "Pimento (S)",
                        "category": "Condiments and Spices", "unit": "100's",
                        "volume": 1 if price else None, "traded": price is not None,
                        "price": price, "price_previous": 40,
                    }],
                }
                (data / "daily" / f"{day}.json").write_text(json.dumps(report))
            with patch.object(board, "DATA_DIR", data), patch.object(
                    board, "SITE_DATA_DIR", data / "site"):
                board.main()
            item, = board.load(data / "site/summary.json")["commodities"]
            self.assertEqual(item["tier"], "not-at-market")
            self.assertEqual(item["last_traded"], {"date": "2026-12-08", "price": 40})
            self.assertIsNone(item["price"])
            for key in ("price_level", "price_change", "value"):
                self.assertNotIn(key, item)
