from __future__ import annotations

import unittest

from _harness import WebTestCase, search_in_term

SPRING = ("2027", "U000200001U000300001")
WINTER = ("2026", "U000200002U000300002")


class SemesterIsolationTests(WebTestCase):
    """Sheets belong to one semester; switching semesters must never show or fill
    another semester's sheet (2026-12-17 usability test)."""

    def _add_first_timed(self, page, year, term):
        return page.evaluate(
            """async ([y, t]) => {
              const c = (await termRows(y, t)).find((r) => (r.slots || []).some((s) => s.start_time));
              addToTT(c); return classKey(c); }""", [year, term])

    def test_empty_semester_survives_a_reload(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
            self._add_first_timed(page, *SPRING)
            page.evaluate("(k) => switchSemester(k)", "|".join(WINTER))
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("() => typeof meta !== 'undefined' && meta.cur && document.querySelector('#activeName')")
            page.wait_for_timeout(300)
            state = page.evaluate("""() => ({ cur: meta.cur, active: activeId(),
              rows: timetable.length, name: document.querySelector('#activeName').textContent,
              blocks: document.querySelectorAll('.ttx-block:not(.preview)').length })""")
            self.assertEqual(state["cur"], "|".join(WINTER))
            self.assertIsNone(state["active"])
            self.assertEqual((state["rows"], state["blocks"]), (0, 0))
            self.assertIn("시간표 없음", state["name"])
        self._run(steps, goto=self.base)

    def test_a_class_from_another_semester_goes_to_its_own_sheet(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
            page.evaluate("(k) => switchSemester(k)", "|".join(SPRING))
            spring_key = self._add_first_timed(page, *SPRING)
            winter_key = self._add_first_timed(page, *WINTER)
            state = page.evaluate("""() => ({ cur: meta.cur,
              sems: meta.ids.map((id) => meta.sems[id]),
              tt: timetable.map(classKey) })""")
            self.assertEqual(state["cur"], "|".join(WINTER))
            self.assertEqual(state["tt"], [winter_key])
            self.assertEqual(sorted(state["sems"]), sorted(["|".join(SPRING), "|".join(WINTER)]))
            self.assertNotIn(spring_key, state["tt"])
        self._run(steps, goto=self.base, setup=lambda p: p.on("dialog", lambda d: d.dismiss()))


class ResultsScrollTests(WebTestCase):
    def test_wish_and_add_keep_the_results_scroll_position(self) -> None:
        def steps(page):
            names = search_in_term(page, *SPRING, "대학 글쓰기")
            self.assertGreater(len(names), 40)
            card = page.locator("#results > li").nth(40)
            card.scroll_into_view_if_needed()
            top = page.evaluate("() => document.querySelector('#results').scrollTop")
            self.assertGreater(top, 0)
            card.locator(".radd").click()        # a real click: a JS click did not reproduce it
            page.wait_for_timeout(300)
            self.assertEqual(page.evaluate("() => document.querySelector('#results').scrollTop"), top)
        self._run(steps, goto=self.base)


if __name__ == "__main__":
    unittest.main()
