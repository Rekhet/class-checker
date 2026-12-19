from __future__ import annotations

import unittest

from _harness import WebTestCase, search_in_term

SPRING = "2027|U000200001U000300001"
WINTER = "2026|U000200002U000300002"


class CalendarRangeTests(WebTestCase):
    def test_unknown_semester_asks_for_dates_and_known_one_fills_them(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
            page.evaluate("(k) => switchSemester(k)", SPRING)
            self.assertEqual(page.input_value("#icsStart"), "")
            self.assertIn("개강·종강일", page.text_content("#calendarNotice"))
            page.evaluate("(k) => switchSemester(k)", WINTER)
            self.assertEqual(page.input_value("#icsStart"), "2026-12-22")
            self.assertEqual(page.text_content("#calendarNotice"), "")
        self._run(steps, goto=self.base)


class NoNativeDialogTests(WebTestCase):
    def test_rename_inline_and_delete_asks_in_page(self) -> None:
        def steps(page):
            page.on("dialog", lambda d: self.fail(f"native dialog: {d.message}"))
            page.wait_for_function("() => document.querySelector('#ttSheets .tt-sheet.add')")
            page.click("#ttSheets .tt-sheet.add")
            page.click("#ttSheets .tt-sheet.active .sheet-pen")
            page.fill("#ttSheets .sheet-rename", "플랜 B")
            page.keyboard.press("Enter")
            page.wait_for_function("() => document.querySelector('#activeName').textContent === '플랜 B'")
            page.click("#ttSheets .tt-sheet.active .sheet-x")
            page.locator("#toast .toast-act", has_text="삭제").click()
            page.wait_for_function("() => !document.querySelector('#ttSheets').textContent.includes('플랜 B')")
        self._run(steps, goto=self.base)


class GradTests(WebTestCase):
    PAGE_HASH = "#grad"

    def test_authoring_notes_are_folded_and_unmet_courses_search(self) -> None:
        def steps(page):
            page.wait_for_selector(".gm-major")
            page.locator(".gm-major").first.select_option("간호학과")
            page.wait_for_selector("#gradBody .grad-dev")
            visible = page.locator("#gradBody > * .grad-note:not(details .grad-note)").all_text_contents()
            self.assertFalse(any("미인코딩" in t or "Read 시" in t for t in visible))
            self.assertIn("미인코딩", page.text_content("#gradBody details.grad-dev"))
            self.assertIn("①", page.text_content(".gp-label"))
        self._run(steps, goto=self.base)

    def test_unmet_course_link_searches_the_timetable(self) -> None:
        def steps(page):
            page.wait_for_selector(".gm-major")
            page.locator(".gm-major").first.select_option("통계학과")
            page.wait_for_selector("#gradBody .chk-find")
            code = page.locator("#gradBody .chk-find + .chk-code").first.text_content()
            page.locator("#gradBody .chk-find").first.click()
            page.wait_for_function("(c) => document.querySelector('#name')?.value === c", arg=code)
            page.wait_for_function("() => document.querySelector('#resultCount').textContent.includes('검색됨')")
        self._run(steps, goto=self.base)


class HeaderAndTrendTests(WebTestCase):
    PAGE_HASH = "#trend"

    def test_scope_hidden_off_timetable_and_trend_opens_on_the_whole_span(self) -> None:
        def steps(page):
            page.wait_for_function(
                "(v) => [...(document.querySelector('#trendTerm')?.options || [])].some((o) => o.value === v)",
                arg=WINTER)
            self.assertTrue(page.evaluate("() => document.querySelector('#scopeInfo').hidden"))
            page.select_option("#trendTerm", WINTER)
            page.wait_for_function("() => _trend.all === true")
            self.assertIn("전체 기간", page.text_content("#trendWinLabel"))
            page.click("#trendPrev")
            page.wait_for_function("() => document.querySelector('#trendWinLabel').textContent.includes('최신')")
        self._run(steps, goto=self.base)


class PhoneExploreTests(WebTestCase):
    def test_history_keeps_section_and_groups_terms(self) -> None:
        def steps(page):
            page.evaluate("() => { location.hash = 'code/F37.202'; }")
            page.wait_for_selector(".ex-hist .ex-hrow")
            sec = page.locator(".ex-hist .ex-hrow .ex-h-sec").first
            self.assertTrue(sec.is_visible())
            self.assertEqual(page.evaluate(
                "() => getComputedStyle(document.querySelector('.ex-sem-cont .ex-h-sem')).visibility"), "hidden")
        self._run(steps, goto=self.base, viewport={"width": 390, "height": 844})


if __name__ == "__main__":
    unittest.main()
