from __future__ import annotations

import unittest

from _harness import WebTestCase, search_in_term

SPRING = ("2027", "U000200001U000300001")
WINTER = ("2026", "U000200002U000300002")
FALL = ("2026", "U000200002U000300001")


class ExploreTimetableLinkTests(WebTestCase):
    def test_code_search_and_drawer_history_link(self) -> None:
        def steps(page):
            names = search_in_term(page, *FALL, "F37.202")
            self.assertTrue(names and all("컴퓨터의 개념" in n for n in names))
            page.locator("#results > li").first.click()
            page.wait_for_selector("#detailDrawer:not(.hidden) .d-hist")
            page.click("#detailDrawer .d-hist")
            page.wait_for_function("() => location.hash.startsWith('#code/F37.202')")
        self._run(steps, goto=self.base)

    def test_history_row_opens_detail_and_current_term_row_adds(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
            page.evaluate("(k) => switchSemester(k)", "|".join(SPRING))
            page.evaluate("() => { location.hash = 'code/F37.202'; }")
            page.wait_for_selector(".ex-hist .ex-hrow")
            add = page.locator(".ex-hist .ex-add").first
            add.click()
            page.wait_for_function("() => timetable.length === 1")
            page.locator(".ex-hist .ex-hrow-open").nth(3).click()
            page.wait_for_selector("#detailDrawer:not(.hidden) #detailTitle")
            self.assertIn("컴퓨터의 개념", page.text_content("#detailTitle"))
        self._run(steps, goto=self.base)


class TrendPathTests(WebTestCase):
    PAGE_HASH = "#trend"

    def test_chart_shows_now_and_course_buttons_and_feed_times(self) -> None:
        def steps(page):
            page.wait_for_function(
                "(v) => [...(document.querySelector('#trendTerm')?.options || [])].some((o) => o.value === v)",
                arg="|".join(WINTER))
            page.select_option("#trendTerm", "|".join(WINTER))
            page.wait_for_function("() => !!_trend.live && _trend.term === 'U000200002U000300002'")
            page.select_option("#trendFeedMode", "all")
            page.select_option("#trendFeedHours", "0")
            page.wait_for_selector("#trendFeedList .tf-when")
            page.locator("#trendFeedList .tf-name").first.click()
            page.wait_for_function("() => document.querySelector('#trendNow').textContent.includes('기준')")
            page.wait_for_function("() => !document.querySelector('#trendDetail').classList.contains('hidden')")
            page.click("#trendDetail")
            page.wait_for_selector("#detailDrawer:not(.hidden) #detailTitle")
        self._run(steps, goto=self.base)

    def test_a_term_without_trend_offers_the_latest_one(self) -> None:
        def steps(page):
            page.wait_for_function(
                "(v) => [...(document.querySelector('#trendTerm')?.options || [])].some((o) => o.value === v)",
                arg="|".join(SPRING))
            page.select_option("#trendTerm", "|".join(SPRING))
            page.wait_for_selector("#trendMsg button")
            page.click("#trendMsg button")
            page.wait_for_function("() => !!_trend.live")
        self._run(steps, goto=self.base)


class EmptyStateTests(WebTestCase):
    def test_rooms_without_published_rooms_offer_a_term_that_has_them(self) -> None:
        def steps(page):
            page.evaluate("() => { location.hash = 'rooms'; }")
            page.wait_for_function(
                "(v) => [...(document.querySelector('#roomTerm')?.options || [])].some((o) => o.value === v)",
                arg="|".join(SPRING))
            page.select_option("#roomTerm", "|".join(SPRING))
            page.wait_for_selector("#roomsSummary button")
            page.click("#roomsSummary button")
            page.wait_for_function("() => /빈 강의실/.test(document.querySelector('#roomsSummary').textContent)")
        self._run(steps, goto=self.base)

    def test_zero_results_offer_explore(self) -> None:
        def steps(page):
            search_in_term(page, *SPRING, "일반물리학")
            page.wait_for_selector("#results .no-results button")
            page.locator("#results .no-results button").first.click()
            page.wait_for_function("() => location.hash === '#explore'")
            page.wait_for_function("() => document.querySelector('#exploreQ')?.value === '일반물리학'")
        self._run(steps, goto=self.base)


if __name__ == "__main__":
    unittest.main()
