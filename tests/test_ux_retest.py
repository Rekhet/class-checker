"""Fixes from the 2026-12-20 usability retest (docs/plans/2026-12-20-web-ux-retest-fixes.md
in the scraper repo)."""
from __future__ import annotations

import json
import unittest

from _harness import WebTestCase, search_in_term

SPRING = ("2027", "U000200001U000300001")
WINTER = ("2026", "U000200002U000300002")
FALL = ("2026", "U000200002U000300001")
PHONE = dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)


def _manual(name, code, start, end):
    return {"manual": True, "term": "MANUAL", "year": "", "name": name, "sbjt_cd": code,
            "lt_no": "1", "credits": 1,
            "slots": [{"day_index": 0, "start_time": start, "end_time": end}]}


class ImportKeepsSemestersApartTests(WebTestCase):
    """N1: a timetable file from another semester is never mixed into this one."""

    def _spring_file(self, page) -> str:
        search_in_term(page, *SPRING, "F37.202")
        page.locator("#results > li .radd").first.click()
        page.wait_for_function("() => timetable.length === 1")
        return page.evaluate("() => JSON.stringify({ version: 2, timetable: timetable.map(classRef) })")

    def _winter_sheet_with_one_class(self, page) -> None:
        page.evaluate("(k) => switchSemester(k)", "|".join(WINTER))
        search_in_term(page, *WINTER, "")
        page.locator("#results > li .radd").first.click()
        page.wait_for_function("(k) => meta.cur === k && timetable.length === 1", arg="|".join(WINTER))

    def _import(self, page, text: str) -> None:
        page.set_input_files("#ttImportFile", files=[{
            "name": "timetable.json", "mimeType": "application/json", "buffer": text.encode()}])

    def test_import_switches_to_the_file_semester_and_asks_before_replacing(self) -> None:
        def steps(page):
            text = self._spring_file(page)
            self._winter_sheet_with_one_class(page)
            winter_before = page.evaluate("() => JSON.stringify(timetable.map(classRef))")
            self._import(page, text)
            page.wait_for_selector("#toast.show .toast-act >> text=새 시간표로")
            self.assertEqual(page.evaluate("() => meta.cur"), "|".join(SPRING))
            page.click("#toast .toast-act >> text=새 시간표로")
            page.wait_for_function("(k) => meta.ids.filter((id) => meta.sems[id] === k).length === 2",
                                   arg="|".join(SPRING))
            self.assertEqual(page.evaluate("() => timetable.length"), 1)
            self.assertEqual(page.evaluate("() => timetable.every((c) => semKey(c) === meta.cur)"), True)
            # the winter sheet is untouched
            page.evaluate("(k) => switchSemester(k)", "|".join(WINTER))
            self.assertEqual(page.evaluate("() => JSON.stringify(timetable.map(classRef))"), winter_before)
        self._run(steps, goto=self.base)

    def test_import_into_a_semester_without_sheets_creates_one(self) -> None:
        def steps(page):
            text = self._spring_file(page)
            page.evaluate("(k) => switchSemester(k)", "|".join(WINTER))
            page.evaluate("() => _removeSheets(new Set(meta.ids.filter((id) => meta.sems[id] === '%s')))"
                          % "|".join(SPRING))
            self._import(page, text)
            page.wait_for_function("(k) => meta.cur === k && timetable.length === 1", arg="|".join(SPRING))
        self._run(steps, goto=self.base)


class AddToastTests(WebTestCase):
    def test_clash_is_named_in_the_add_toast(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof addToTT === 'function' && meta.cur")
            page.evaluate("(c) => addToTT(c)", _manual("수업가", "M-A", "09:00", "10:30"))
            page.evaluate("(c) => addToTT(c)", _manual("수업나", "M-B", "10:00", "11:00"))
            page.wait_for_selector("#toast.show")
            self.assertIn("시간 겹침: 수업가", page.text_content("#toast"))
        self._run(steps, goto=self.base)

    def test_timetable_link_switches_tabs_from_explore(self) -> None:
        for ctx in ({}, PHONE):
            with self.subTest(phone=bool(ctx)):
                def steps(page):
                    page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
                    page.evaluate("(k) => switchSemester(k)", "|".join(SPRING))
                    page.evaluate("() => { location.hash = 'code/F37.202'; }")
                    page.wait_for_selector(".ex-hist .ex-add")
                    page.locator(".ex-hist .ex-add").first.click()
                    page.wait_for_selector("#toast.show .toast-act >> text=시간표 보기")
                    page.click("#toast .toast-act >> text=시간표 보기")
                    page.wait_for_function("() => currentPage() === 'timetable' && location.hash === '#timetable'")
                self._run(steps, goto=self.base, **ctx)


class BackClosesDetailTests(WebTestCase):
    def test_back_button_closes_the_drawer_and_stays_on_the_site(self) -> None:
        for ctx in ({}, PHONE):
            with self.subTest(phone=bool(ctx)):
                def steps(page):
                    search_in_term(page, *FALL, "F37.202")
                    page.locator("#results > li").first.click()
                    page.wait_for_selector("#detailDrawer:not(.hidden) #detailTitle")
                    page.go_back()
                    page.wait_for_function("() => document.querySelector('#detailDrawer').classList.contains('hidden')")
                    self.assertIn("/index.html", page.url)
                    # closing with the X leaves no extra entry to step through
                    page.locator("#results > li").first.click()
                    page.wait_for_selector("#detailDrawer:not(.hidden) .d-close")
                    page.click("#detailDrawer .d-close")
                    page.wait_for_function("() => !history.state?.cpDetail")
                self._run(steps, goto=self.base, **ctx)


class SearchDisplayTests(WebTestCase):
    def test_sections_of_one_subject_come_in_number_order(self) -> None:
        def steps(page):
            search_in_term(page, *SPRING, "컴퓨터의 개념")
            secs = page.eval_on_selector_all(
                "#results > li", "ns => ns.map(n => n.dataset.classKey.split('|').pop())")
            self.assertGreater(len(secs), 5)
            self.assertEqual(secs, sorted(secs))
        self._run(steps, goto=self.base)

    def test_code_with_a_section_finds_that_section(self) -> None:
        def steps(page):
            for q in ("F37.202 003", "f37.202-3", "F37.202(003)"):
                names = search_in_term(page, *FALL, q)
                self.assertEqual(len(names), 1, q)
                key = page.get_attribute("#results > li", "data-class-key")
                self.assertTrue(key.endswith("003"), key)
        self._run(steps, goto=self.base)

    def test_upcoming_term_detail_hides_zero_counts(self) -> None:
        def steps(page):
            search_in_term(page, *SPRING, "F37.202")
            page.locator("#results > li").first.click()
            page.wait_for_selector("#detailDrawer:not(.hidden) .d-rows")
            rows = page.eval_on_selector_all("#detailDrawer .d-row span:first-child", "ns => ns.map(n => n.textContent)")
            self.assertIn("정원", rows)
            self.assertNotIn("신청", rows)
            self.assertNotIn("수강", rows)
        self._run(steps, goto=self.base)

    def test_collapsed_filters_show_a_summary(self) -> None:
        def steps(page):
            search_in_term(page, *FALL, "", checkbox=("#seatsOnly", True))
            self.assertTrue(page.is_hidden("#filterSummary"))       # open: no summary
            page.click("#filterToggle")
            page.wait_for_selector("#filterSummary:not([hidden])")
            self.assertIn("여석 있음", page.text_content("#filterSummary"))
            page.click("#filterSummary")
            page.wait_for_function("() => document.querySelector('#advFilters').classList.contains('open')")
        self._run(steps, goto=self.base)

    def test_current_and_upcoming_history_rows_show_times(self) -> None:
        def steps(page):
            page.goto(self.base_url + "/index.html#code/F37.202", wait_until="domcontentloaded")
            page.wait_for_selector(".ex-hist .ex-h-time")
            terms = page.eval_on_selector_all(".ex-hist .ex-hrow:has(.ex-h-time)",
                                              "ns => [...new Set(ns.map(n => n.dataset.term))]")
            self.assertTrue(set(terms) <= {"|".join(SPRING), "|".join(WINTER)}, terms)
            self.assertIn("|".join(SPRING), terms)
            # past terms stay as they were
            self.assertEqual(page.locator(".ex-hist .ex-hrow[data-term='%s'] .ex-h-time" % "|".join(FALL)).count(), 0)
        self._run(steps)


class TouchHeaderCalendarTests(WebTestCase):
    def test_typed_dates_are_kept_per_semester(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
            page.evaluate("(k) => switchSemester(k)", "|".join(SPRING))
            self.assertNotEqual(page.text_content("#calendarNotice"), "")
            page.fill("#icsStart", "2027-03-02")
            page.fill("#icsEnd", "2027-06-15")
            page.dispatch_event("#icsEnd", "change")
            self.assertEqual(page.text_content("#calendarNotice"), "")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
            page.evaluate("(k) => switchSemester(k)", "|".join(SPRING))
            self.assertEqual(page.input_value("#icsStart"), "2027-03-02")
            self.assertEqual(page.input_value("#icsEnd"), "2027-06-15")
            # another semester keeps its own (official) dates
            page.evaluate("(k) => switchSemester(k)", "|".join(WINTER))
            self.assertEqual(page.input_value("#icsStart"), "2026-12-22")
        self._run(steps, goto=self.base)

    def test_calendar_export_names_the_tba_classes_left_out(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof addToTT === 'function' && meta.cur")
            page.evaluate("(k) => switchSemester(k)", "|".join(WINTER))
            page.evaluate("(c) => addToTT(c)", _manual("시간 있음", "M-T", "09:00", "10:00"))
            tba = _manual("시간 미정 수업", "M-U", "09:00", "10:00"); tba["slots"] = []
            page.evaluate("(c) => addToTT(c)", tba)
            with page.expect_download():
                page.click("#ttIcs")
            page.wait_for_function("() => document.querySelector('#toast').textContent.includes('시간미정 강좌 1개')")
            self.assertIn("시간 미정 수업", page.text_content("#toast"))
        self._run(steps, goto=self.base, accept_downloads=True)

    def test_drawer_hides_the_floating_button_and_lifts_the_toast(self) -> None:
        def steps(page):
            search_in_term(page, *FALL, "F37.202")
            page.locator("#results > li .radd").first.click()
            page.wait_for_function("() => timetable.length === 1")
            page.locator("#results > li").nth(1).click()
            page.wait_for_selector("#detailDrawer:not(.hidden) #detailTitle")
            self.assertTrue(page.is_hidden("#showTimetable"))
            page.evaluate("() => showToast('x')")
            top = page.evaluate("() => document.querySelector('#toast').getBoundingClientRect().top")
            self.assertLess(top, 200)
            sizes = page.evaluate("() => { const r = document.querySelector('#detailDrawer .d-close').getBoundingClientRect(); return [r.width, r.height]; }")
            self.assertGreaterEqual(min(sizes), 44)
        self._run(steps, goto=self.base, **PHONE)

    def test_theme_button_keeps_the_right_edge_on_other_tabs(self) -> None:
        def steps(page):
            page.wait_for_selector("#themeToggle")
            xs = []
            for h in ("#timetable", "#explore", "#trend"):
                page.evaluate("(h) => { location.hash = h; }", h)
                page.wait_for_timeout(200)
                xs.append(page.evaluate("() => document.querySelector('#themeToggle').getBoundingClientRect().right"))
            self.assertLess(max(xs) - min(xs), 2, xs)
        self._run(steps, goto=self.base, viewport={"width": 1400, "height": 900})


class TrendRoomsGradTests(WebTestCase):
    def test_trend_and_rooms_terms_are_newest_first(self) -> None:
        def steps(page):
            for h, sel in (("#trend", "#trendTerm"), ("#rooms", "#roomTerm")):
                page.evaluate("(h) => { location.hash = h; }", h)
                page.wait_for_function("(s) => document.querySelector(s)?.options.length > 3", arg=sel)
                ranks = page.evaluate("(s) => [...document.querySelector(s).options].map((o) => semRankKey(o.value))", sel)
                self.assertEqual(ranks, sorted(ranks, reverse=True), h)
        self._run(steps, goto=self.base)

    def test_rooms_now_moves_to_the_current_semester(self) -> None:
        def steps(page):
            page.evaluate("() => { location.hash = 'rooms'; }")
            page.wait_for_function("() => document.querySelector('#roomTerm')?.options.length > 3")
            page.select_option("#roomTerm", "|".join(SPRING))
            page.click("#roomNow")
            self.assertEqual(page.input_value("#roomTerm"), "|".join(WINTER))   # status "current"
        self._run(steps, goto=self.base)

    def test_trend_all_span_shades_collection_gaps(self) -> None:
        def steps(page):
            page.wait_for_function(
                "(v) => [...(document.querySelector('#trendTerm')?.options || [])].some((o) => o.value === v)",
                arg="|".join(FALL))
            page.select_option("#trendTerm", "|".join(FALL))
            page.wait_for_function("() => !!_trend.live && _trend.term === 'U000200002U000300001'")
            page.select_option("#trendFeedMode", "all")
            page.select_option("#trendFeedHours", "0")
            page.wait_for_selector("#trendFeedList .tf-name")
            page.locator("#trendFeedList .tf-name").first.click()
            page.wait_for_selector("#trendChart svg")
            if not page.evaluate("() => _trend.all"):
                page.click("#trendAll")
            page.wait_for_function("() => _trend.all === true", timeout=30000)
            page.wait_for_timeout(300)
            gaps = page.evaluate("() => _trend.t.some((x, i) => i && x - _trend.t[i - 1] > TREND_GAP_SEC)")
            self.assertTrue(gaps, "fixture expectation: the 2026 2학기 span has collection gaps")
            self.assertGreater(page.locator("#trendChart rect.trend-gap").count(), 0)
        self._run(steps, goto=self.base_url + "/index.html#trend")

    def test_grad_counts_english_classes_from_the_timetable(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
            page.evaluate("(k) => switchSemester(k)", "|".join(FALL))
            search_in_term(page, *FALL, "", checkbox=("#englishOnly", True))
            page.locator("#results > li .radd").first.click()
            page.wait_for_function("() => timetable.length === 1")
            page.evaluate("() => _gradSetPick(meta.cur, activeId())")
            page.evaluate("() => { location.hash = 'grad'; }")
            page.wait_for_selector(".gm-major")
            page.locator(".gm-major").first.select_option("통계학과")
            page.wait_for_function("() => document.querySelector('#gradBody').textContent.includes('시간표의 영어강의 1과목')")
            self.assertNotIn("강의언어 데이터 미수집", page.text_content("#gradBody"))
        self._run(steps, goto=self.base)


if __name__ == "__main__":
    unittest.main()
