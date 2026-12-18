from __future__ import annotations

import unittest

from _harness import WebTestCase, search_in_term

YEAR, TERM = "2026", "U000200002U000300001"


class LoadFailureTests(WebTestCase):
    def test_a_failed_term_load_is_retried_without_reloading(self) -> None:
        blocked = {"on": True}

        def setup(page):
            def handle(route):
                if blocked["on"]:
                    route.abort("failed")
                else:
                    route.continue_()
            page.route(f"**/data/classes/{YEAR}_{TERM}.json", handle)

        def steps(page):
            page.wait_for_function("() => document.querySelector('#term')?.options.length > 1")
            page.select_option("#year", YEAR)
            page.select_option("#term", TERM)
            page.fill("#name", "통계")
            page.click("#searchForm button[type=submit]")
            page.wait_for_function(
                "() => document.querySelector('#resultCount').textContent.includes('불러오지 못했습니다')")
            self.assertTrue(page.is_visible("#retrySearch"))
            self.assertTrue(page.is_disabled("#expCsv"))
            blocked["on"] = False
            page.click("#retrySearch")
            page.wait_for_function(
                "() => document.querySelector('#resultCount').textContent.includes('검색됨')")
            self.assertFalse(page.is_visible("#retrySearch"))
            self.assertGreater(page.locator("#results > li").count(), 0)
        self._run(steps, goto=self.base, setup=setup)


class KeyboardAndFocusTests(WebTestCase):
    def test_sheet_tabs_are_buttons(self) -> None:
        def steps(page):
            page.wait_for_function("() => document.querySelector('#ttSheets .tt-sheet.add')")
            page.focus("#ttSheets .tt-sheet.add")
            page.keyboard.press("Enter")
            page.wait_for_function("() => document.querySelectorAll('#ttSheets .tt-sheet-main').length >= 1")
            kinds = page.eval_on_selector_all(
                "#ttSheets .tt-sheet button", "bs => bs.map((b) => b.className)")
            self.assertIn("tt-sheet-main", kinds)
            self.assertIn("sheet-pen", kinds)
            self.assertIn("sheet-x", kinds)
            # the active tab no longer opens a rename prompt when clicked
            page.on("dialog", lambda d: self.fail(f"unexpected dialog: {d.message}"))
            page.click("#ttSheets .tt-sheet.active .tt-sheet-main")
        self._run(steps, goto=self.base)

    def test_closing_the_drawer_returns_focus_to_the_card(self) -> None:
        def steps(page):
            search_in_term(page, YEAR, TERM, "통계")
            card = page.locator("#results > li").first
            key = card.get_attribute("data-class-key")
            card.focus()
            page.keyboard.press("Enter")
            page.wait_for_selector("#detailDrawer:not(.hidden) .d-close")
            page.keyboard.press("Escape")
            page.wait_for_function("() => document.querySelector('#detailDrawer').classList.contains('hidden')")
            page.wait_for_timeout(100)
            self.assertEqual(page.evaluate("() => document.activeElement?.dataset.classKey"), key)
        self._run(steps, goto=self.base)


class ManualEntryTests(WebTestCase):
    def test_reversed_times_are_refused_and_the_input_kept(self) -> None:
        def steps(page):
            page.wait_for_function("() => document.querySelector('#mDay')?.options.length > 1")
            page.click("#ttAddManual")
            page.fill("#mName", "스터디")
            page.select_option("#mDay", "1")
            page.fill("#mStart", "15:00")
            page.fill("#mEnd", "14:00")
            page.click("#manualForm button[type=submit]")
            self.assertIn("종료 시간", page.text_content("#manualError"))
            self.assertEqual(page.input_value("#mName"), "스터디")
            self.assertEqual(page.evaluate("() => timetable.length"), 0)
        self._run(steps, goto=self.base)


class NarrowRoundTripTests(WebTestCase):
    def test_add_then_jump_to_the_timetable_and_back(self) -> None:
        def steps(page):
            search_in_term(page, YEAR, TERM, "통계")
            page.locator("#results > li").nth(2).locator(".radd").click()
            page.wait_for_selector("#toast.show .toast-act")
            y0 = page.evaluate("() => scrollY")
            page.click("#toast .toast-act")
            page.wait_for_function("() => !document.querySelector('#backToSearch').hidden")
            page.click("#backToSearch")
            page.wait_for_timeout(200)
            self.assertAlmostEqual(page.evaluate("() => scrollY"), y0, delta=2)
        self._run(steps, goto=self.base, viewport={"width": 390, "height": 844})


if __name__ == "__main__":
    unittest.main()
