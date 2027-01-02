"""User flows from the 2026-12-17 / 12-20 usability tests, one app load per flow.

Terms are looked up from the index (status, data present), never hard-coded, so
a semester rollover does not break these tests. Text, position and size details
are left to preview screenshots (docs/audits/2026-12-21-test-suite-audit.md)."""
from __future__ import annotations

import unittest

from _harness import WebTestCase, search_in_term

PHONE = dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)

# regular (non-seasonal) terms newest first, by status
TERMS = """async () => {
  const idx = await dataIndex();
  const k = (t) => `${t.year}|${t.term}`;
  const reg = idx.terms.filter((t) => t.term.endsWith('U000300001'))
    .sort((a, b) => semRankKey(k(b)) - semRankKey(k(a)));
  return { past: reg.filter((t) => t.status === 'past').map(k),
           upcoming: reg.filter((t) => t.status === 'upcoming').map(k) };
}"""
FIRST_TIMED = """async (key) => {
  const [y, t] = key.split('|');
  return (await termRows(y, t)).find((r) => (r.slots || []).some((s) => s.start_time));
}"""


def _ready(page):
    page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur && _dataIndex")
    return page.evaluate(TERMS)


class SemesterSafetyFlow(WebTestCase):
    def test_semesters_stay_apart_across_add_import_reload_and_sheet_edits(self) -> None:
        def steps(page):
            page.on("dialog", lambda d: self.fail(f"native dialog: {d.message}"))
            terms = _ready(page)
            a, b, c = terms["past"][:3]
            page.evaluate("(k) => switchSemester(k)", a)
            page.evaluate("async (k) => addToTT(await (%s)(k))" % FIRST_TIMED, a)
            exported = page.evaluate("() => JSON.stringify({ version: 2, timetable: timetable.map(classRef) })")
            # a class from another semester goes to that semester's own sheet
            page.evaluate("async (k) => addToTT(await (%s)(k))" % FIRST_TIMED, b)
            self.assertEqual(page.evaluate("() => meta.cur"), b)
            self.assertEqual(page.evaluate("() => timetable.every((x) => semKey(x) === meta.cur)"), True)
            b_sheet = page.evaluate("() => JSON.stringify(timetable.map(classRef))")
            # importing semester a's file while on b: switches to a, asks, never touches b
            page.set_input_files("#ttImportFile", files=[{
                "name": "t.json", "mimeType": "application/json", "buffer": exported.encode()}])
            page.locator("#toast.show .toast-act", has_text="새 시간표로").click()
            page.wait_for_function("(k) => meta.cur === k && meta.ids.filter((i) => meta.sems[i] === k).length === 2", arg=a)
            page.evaluate("(k) => switchSemester(k)", b)
            self.assertEqual(page.evaluate("() => JSON.stringify(timetable.map(classRef))"), b_sheet)
            # sheet edits stay in the page: inline rename, delete confirmed in a toast
            page.click("#ttSheets .tt-sheet.active .sheet-pen")
            page.fill("#ttSheets .sheet-rename", "플랜 B")
            page.keyboard.press("Enter")
            page.wait_for_function("() => document.querySelector('#activeName').textContent === '플랜 B'")
            page.click("#ttSheets .tt-sheet.active .sheet-x")
            page.locator("#confirmModal:not(.hidden) .confirm-ok", has_text="삭제").click()
            page.wait_for_function("() => !document.querySelector('#ttSheets').textContent.includes('플랜 B')")
            # a semester without sheets stays empty after a reload (no other semester's sheet)
            page.evaluate("(k) => switchSemester(k)", c)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("() => typeof meta !== 'undefined' && meta.cur && document.querySelector('#activeName')")
            page.wait_for_timeout(300)
            self.assertEqual(page.evaluate("() => [meta.cur, activeId(), timetable.length]"), [c, None, 0])
            self.assertIn("시간표 없음", page.text_content("#activeName"))
            # calendar range: a semester in config.js fills it, any other leaves it empty
            known = page.evaluate("() => Object.keys(window.SEMESTER_DATES || {})[0] || null")
            if known:
                page.evaluate("(k) => switchSemester(k)", known)
                self.assertEqual(page.input_value("#icsStart"), page.evaluate("(k) => SEMESTER_DATES[k][0]", known))
            page.evaluate("(k) => switchSemester(k)", c if c != known else b)
            self.assertEqual(page.input_value("#icsStart"), "")
        self._run(steps, goto=self.base, accept_downloads=True)


class SearchFlow(WebTestCase):
    def test_search_add_swap_scroll_code_and_wish(self) -> None:
        def steps(page):
            key = _ready(page)["past"][0]
            year, term = key.split("|")
            page.evaluate("(k) => switchSemester(k)", key)     # 담기 elsewhere would switch and re-search
            search_in_term(page, year, term, "대학 글쓰기")
            cards = page.locator("#results > li")
            n = cards.count()
            self.assertGreater(n, 41, "fixture expectation: 대학 글쓰기 has many sections")
            keys = page.eval_on_selector_all("#results > li", "ns => ns.map((n) => n.dataset.classKey)")
            # one subject's sections come in number order
            by_code = {}
            for k in keys:
                code, lt = k.split("|")[-2:]
                by_code.setdefault(code, []).append(lt)
            for lts in by_code.values():
                self.assertEqual(lts, sorted(lts))
            # 담기 deep in the list keeps the scroll position (a real click; JS did not reproduce it)
            card = cards.nth(40)
            card.scroll_into_view_if_needed()
            top = page.evaluate("() => document.querySelector('#results').scrollTop")
            card.locator(".radd").click()
            page.wait_for_timeout(300)
            self.assertEqual(page.evaluate("() => document.querySelector('#results').scrollTop"), top)
            # a second section of the same subject offers to swap
            sib = next(i for i, k in enumerate(keys) if i != 40 and k.split("|")[-2] == keys[40].split("|")[-2])
            cards.nth(sib).locator(".radd").click()
            page.locator("#toast.show .toast-act", has_text="바꾸기").click()
            page.wait_for_function("() => timetable.length === 1")
            # code + section finds exactly that section
            code, lt = keys[0].split("|")[-2:]
            self.assertEqual(len(search_in_term(page, year, term, f"{code} {lt}")), 1)
            # 찜 is a tab showing the term
            page.locator("#results > li").first.locator(".rwish").click()
            page.click("#wishToggle")
            self.assertTrue(page.is_visible("#wishPanel") and not page.is_visible("#results"))
            page.click("#resultsTab")
            # zero results lead to 강의탐색 with the query
            search_in_term(page, year, term, "없는강좌이름zz")
            page.locator("#results .no-results button").first.click()
            page.wait_for_function("() => document.querySelector('#exploreQ')?.value === '없는강좌이름zz'")
        self._run(steps, goto=self.base)


class CrossTabPhoneFlow(WebTestCase):
    def test_explore_to_timetable_and_back_button(self) -> None:
        def steps(page):
            key = _ready(page)["past"][0]
            page.evaluate("(k) => switchSemester(k)", key)
            code = page.evaluate("async (k) => (await (%s)(k)).sbjt_cd" % FIRST_TIMED, key)
            page.evaluate("(c) => { location.hash = 'code/' + c; }", code)
            # a history row opens its detail; back closes the drawer and stays on the site
            page.wait_for_selector(".ex-hist .ex-hrow-open")
            page.locator(".ex-hist .ex-hrow-open").first.click()
            page.wait_for_selector("#detailDrawer:not(.hidden) #detailTitle")
            page.go_back()
            page.wait_for_function("() => document.querySelector('#detailDrawer').classList.contains('hidden')")
            self.assertIn("/index.html", page.url)
            # 담기 on the timetable's semester row, then '시간표 보기' switches tabs
            page.locator(".ex-hist .ex-add").first.click()
            page.locator("#toast.show .toast-act", has_text="시간표 보기").click()
            page.wait_for_function("() => currentPage() === 'timetable' && timetable.length === 1")
            # the drawer links back to the history page
            page.locator("#ttList .li-text").first.click()
            page.wait_for_selector("#detailDrawer:not(.hidden) .d-hist")
            page.click("#detailDrawer .d-hist")
            page.wait_for_function("(c) => location.hash.startsWith('#code/' + c)", arg=code)
        self._run(steps, goto=self.base, **PHONE)


class EmptyStateFlow(WebTestCase):
    def test_an_upcoming_term_offers_a_term_with_data(self) -> None:
        def steps(page):
            upcoming = _ready(page)["upcoming"]
            if not upcoming:
                self.skipTest("no upcoming term in the index right now")
            key = upcoming[0]
            page.evaluate("() => { location.hash = 'trend'; }")
            page.wait_for_function("(v) => [...(document.querySelector('#trendTerm')?.options || [])].some((o) => o.value === v)", arg=key)
            page.select_option("#trendTerm", key)
            page.wait_for_selector("#trendMsg button")
            page.click("#trendMsg button")
            page.wait_for_function("() => !!_trend.live")
            page.evaluate("() => { location.hash = 'rooms'; }")
            page.wait_for_function("(v) => [...(document.querySelector('#roomTerm')?.options || [])].some((o) => o.value === v)", arg=key)
            page.select_option("#roomTerm", key)
            page.wait_for_selector("#roomsSummary button")
            page.click("#roomsSummary button")
            page.wait_for_function("() => /빈 강의실/.test(document.querySelector('#roomsSummary').textContent)")
        self._run(steps, goto=self.base)


class FailureAndInputTests(WebTestCase):
    def test_a_failed_term_load_is_retried_without_reloading(self) -> None:
        blocked = {"on": True, "file": None}

        def setup(page):
            def handle(route):
                if blocked["on"] and blocked["file"] and route.request.url.endswith(blocked["file"]):
                    route.abort("failed")
                else:
                    route.continue_()
            page.route("**/data/classes/*.json", handle)

        def steps(page):
            year, term = _ready(page)["past"][1].split("|")   # not loaded at start
            blocked["file"] = f"/{year}_{term}.json"
            page.select_option("#year", year)
            page.select_option("#term", term)
            page.fill("#name", "통계")
            page.click("#searchForm button[type=submit]")
            page.wait_for_function("() => document.querySelector('#resultCount').textContent.includes('불러오지 못했습니다')")
            blocked["on"] = False
            page.click("#retrySearch")
            page.wait_for_function("() => document.querySelector('#resultCount').textContent.includes('검색됨')")
        self._run(steps, goto=self.base, setup=setup)

    def test_keyboard_focus_and_manual_entry_validation(self) -> None:
        def steps(page):
            year, term = _ready(page)["past"][0].split("|")
            search_in_term(page, year, term, "통계")
            card = page.locator("#results > li").first
            key = card.get_attribute("data-class-key")
            card.focus()
            page.keyboard.press("Enter")
            page.wait_for_selector("#detailDrawer:not(.hidden) .d-close")
            page.keyboard.press("Escape")
            page.wait_for_function("() => document.querySelector('#detailDrawer').classList.contains('hidden')")
            page.wait_for_timeout(100)
            self.assertEqual(page.evaluate("() => document.activeElement?.dataset.classKey"), key)
            # reversed times are refused and what was typed is kept
            page.click("#ttAddManual")
            page.fill("#mName", "스터디")
            page.select_option("#mDay", "1")
            page.fill("#mStart", "15:00")
            page.fill("#mEnd", "14:00")
            page.click("#manualForm button[type=submit]")
            self.assertIn("종료 시간", page.text_content("#manualError"))
            self.assertEqual(page.input_value("#mName"), "스터디")
        self._run(steps, goto=self.base)


class GradFlow(WebTestCase):
    def test_grad_counts_english_hides_notes_and_unmet_course_searches(self) -> None:
        def steps(page):
            # an English class in a term with 강의언어 data, picked for the audit
            _ready(page)
            key = page.evaluate("""async () => {
              await dataIndex();
              for (const t of _dataIndex.terms) {
                const rows = await termRows(t.year, t.term);
                if (rows.some((r) => r.language === '영어')) return `${t.year}|${t.term}`;
              } return null; }""")
            self.assertIsNotNone(key, "fixture expectation: some term has 강의언어")
            page.evaluate("(k) => switchSemester(k)", key)
            page.evaluate("""async (k) => { const [y, t] = k.split('|');
              addToTT((await termRows(y, t)).find((r) => r.language === '영어'));
              _gradSetPick(meta.cur, activeId()); }""", key)
            page.evaluate("() => { location.hash = 'grad'; }")
            page.wait_for_selector(".gm-major")
            page.locator(".gm-major").first.select_option("통계학과")
            page.wait_for_function("() => document.querySelector('#gradBody').textContent.includes('시간표의 영어강의 1과목')")
            visible = page.locator("#gradBody > * .grad-note:not(details .grad-note)").all_text_contents()
            self.assertFalse(any("미인코딩" in t for t in visible))
            code = page.locator("#gradBody .chk-find + .chk-code").first.text_content()
            page.locator("#gradBody .chk-find").first.click()
            page.wait_for_function("(c) => document.querySelector('#name')?.value === c", arg=code)
        self._run(steps, goto=self.base)


if __name__ == "__main__":
    unittest.main()
