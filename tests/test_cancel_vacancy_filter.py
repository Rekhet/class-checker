from __future__ import annotations

from collections import defaultdict
import json
import unittest

from _harness import WEB_ROOT, WebTestCase, search_in_term


TERM_DATA = WEB_ROOT / "data" / "classes" / "2026_U000200002U000300001.json"
YEAR = "2026"
TERM = "U000200002U000300001"


def _pick_targets():
    """A course name whose every section carries the 취소여석 badge, and one
    whose every section has the flag collected but off."""
    rows = json.loads(TERM_DATA.read_text(encoding="utf-8"))
    by_name = defaultdict(list)
    for row in rows:
        by_name[row["name"]].append(row)
    with_badge = without_badge = None
    for name, sections in by_name.items():
        flags = [s.get("cancel_vacancy") for s in sections]
        if any(f is None for f in flags):
            continue
        if with_badge is None and all(f == 1 for f in flags):
            with_badge = name
        if without_badge is None and all(f == 0 for f in flags):
            without_badge = name
        if with_badge and without_badge:
            return with_badge, without_badge
    raise AssertionError("term data lacks badge/no-badge courses; re-export?")


class CancelVacancyFilterTests(WebTestCase):
    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.badge_name, cls.plain_name = _pick_targets()

    def _search(self, page, name: str, cancel_only: bool) -> list[str]:
        return search_in_term(page, YEAR, TERM, name, checkbox=("#cancelOnly", cancel_only))

    def _run_page(self, fn) -> None:
        self._run(fn, goto=self.base)

    def test_badged_class_shown_when_filter_on(self) -> None:
        def steps(page):
            names = self._search(page, self.badge_name, cancel_only=True)
            self.assertIn(self.badge_name, names)

        self._run_page(steps)

    def test_unbadged_class_hidden_when_filter_on(self) -> None:
        def steps(page):
            names = self._search(page, self.plain_name, cancel_only=False)
            self.assertIn(self.plain_name, names)  # sanity: visible unfiltered
            names = self._search(page, self.plain_name, cancel_only=True)
            self.assertNotIn(self.plain_name, names)

        self._run_page(steps)

    def test_result_card_shows_cancel_vacancy_tag(self) -> None:
        def steps(page):
            self._search(page, self.badge_name, cancel_only=True)
            tags = page.eval_on_selector_all(
                "#results .rtag.cancel", "nodes => nodes.map(n => n.textContent)"
            )
            self.assertIn("취소여석", tags)

        self._run_page(steps)


if __name__ == "__main__":
    unittest.main()
