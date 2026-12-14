from __future__ import annotations

from collections import defaultdict
import json
import unittest

from _harness import WEB_ROOT, WebTestCase, search_in_term


TERM_DATA = WEB_ROOT / "data" / "classes" / "2026_U000200002U000300001.json"
YEAR = "2026"
TERM = "U000200002U000300001"


def _pick_targets():
    """One course name whose every section has seats left, and one whose
    every section is full (quota - applied <= 0). Grouped by name because
    the search box matches by name and other sections would muddy assertions."""
    rows = json.loads(TERM_DATA.read_text(encoding="utf-8"))
    by_name = defaultdict(list)
    for row in rows:
        by_name[row["name"]].append(row)
    seated = full = None
    for name, sections in by_name.items():
        counted = all(
            s.get("quota") is not None and s.get("applied") is not None
            for s in sections
        )
        if not counted:
            continue
        if seated is None and all(s["quota"] - s["applied"] > 0 for s in sections):
            seated = name
        if full is None and all(s["quota"] - s["applied"] <= 0 for s in sections):
            full = name
        if seated and full:
            return seated, full
    raise AssertionError("term data lacks a fully-seated or fully-full course")


class SeatsFilterTests(WebTestCase):
    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.seated_name, cls.full_name = _pick_targets()

    def _search(self, page, name: str, seats_only: bool) -> list[str]:
        """Run a search on the loaded page; return the result-card names."""
        return search_in_term(page, YEAR, TERM, name, checkbox=("#seatsOnly", seats_only))

    def _run_page(self, fn) -> None:
        self._run(fn, goto=self.base)

    def test_seated_class_shown_when_seats_filter_on(self) -> None:
        def steps(page):
            names = self._search(page, self.seated_name, seats_only=True)
            self.assertIn(self.seated_name, names)

        self._run_page(steps)

    def test_full_class_hidden_when_seats_filter_on(self) -> None:
        def steps(page):
            names = self._search(page, self.full_name, seats_only=False)
            self.assertIn(self.full_name, names)  # sanity: visible unfiltered
            names = self._search(page, self.full_name, seats_only=True)
            self.assertNotIn(self.full_name, names)

        self._run_page(steps)

    def test_rows_without_seat_counts_excluded(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof matchRow === 'function'")
            rejected = page.evaluate(
                "() => !matchRow({quota: null, applied: null}, {seatsOnly: true})"
            )
            self.assertTrue(rejected, "null quota/applied row must not pass seatsOnly")

        self._run_page(steps)


if __name__ == "__main__":
    unittest.main()
