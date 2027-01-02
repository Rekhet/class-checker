from __future__ import annotations

import unittest

from _harness import WebTestCase


YEAR = "2026"
TERM = "U000200002U000300001"


class UIFiltersRedesignTests(WebTestCase):
    def test_layout_header_sem_sheet_tabs_and_quick_toggles(self) -> None:
        def steps(page):
            page.wait_for_function("() => document.querySelector('#semToggle')?.options.length > 0")
            # Semester selector lives in header.topbar, not inside #ttSheets
            self.assertEqual(page.locator("header.topbar #semToggle").count(), 1)
            self.assertEqual(page.locator("#ttSheets .sem-toggle").count(), 0)
            # Sheet tabs live inside the right timetable panel, not above .tt-cols
            self.assertEqual(page.locator(".panel.timetable > #ttSheets").count(), 1)
            # 3 quick toggles stay visible even when #advFilters is collapsed
            self.assertFalse(page.evaluate("() => document.querySelector('#advFilters').classList.contains('open')"))
            for sel in ("#timedOnly", "#emptyOnly", "#seatsOnly"):
                self.assertTrue(page.locator(sel).is_visible(), f"{sel} should be visible when collapsed")
            self.assertEqual(page.locator("#timedQuick").count(), 0)
            # Switching to another tab hides topbarMeta; clicking 시간표 returns cleanly without #timetable and scrolls to top
            page.evaluate("() => { location.hash = 'explore'; }")
            page.wait_for_function("() => document.querySelector('#topbarMeta').hidden === true")
            page.locator("#topnav .nav-link[data-page='timetable']").click()
            page.wait_for_function("() => document.querySelector('#topbarMeta').hidden === false")
            self.assertEqual(page.evaluate("() => location.hash"), "")
            # Clicking 시간표 while scrolled down returns to top without adding #timetable
            page.evaluate("() => window.scrollTo(0, 300)")
            page.locator("#topnav .nav-link[data-page='timetable']").click()
            self.assertEqual(page.evaluate("() => window.scrollY"), 0)
            self.assertEqual(page.evaluate("() => location.hash"), "")
            # Visiting bare #timetable strips the hash cleanly
            page.evaluate("() => { location.hash = 'timetable'; }")
            page.wait_for_function("() => location.hash === ''")

            # Desktop fixed-height frame: search & timetable match heights and stay fixed across search/filter/add
            page.set_viewport_size({"width": 1366, "height": 860})
            h0 = page.evaluate("""() => ({
              s: Math.round(document.querySelector('.panel.search').getBoundingClientRect().height),
              t: Math.round(document.querySelector('.panel.timetable').getBoundingClientRect().height),
            })""")
            self.assertEqual(h0["s"], h0["t"])
            page.fill("#name", "수학")
            page.click("#searchForm button[type=submit]")
            page.wait_for_function("() => document.querySelectorAll('#results > li').length > 2")
            page.locator("#results > li").first.locator(".radd").click()
            page.click("#filterToggle")
            page.wait_for_function("() => getComputedStyle(document.querySelector('#advFilters')).maxHeight === 'none'")
            h1 = page.evaluate("""() => ({
              s: Math.round(document.querySelector('.panel.search').getBoundingClientRect().height),
              t: Math.round(document.querySelector('.panel.timetable').getBoundingClientRect().height),
            })""")
            self.assertEqual(h1, h0)

        self._run(steps, goto=self.base)

    def test_chip_orders_levels_grades_and_grading(self) -> None:
        def steps(page):
            page.wait_for_function("() => document.querySelectorAll('#typeChips .chip-tog').length >= 8")
            types = page.eval_on_selector_all("#typeChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertEqual(
                types[:8],
                ["전필", "전선", "교양", "교직", "일선", "공통", "학석사통합", "논문"],
            )
            levels = page.eval_on_selector_all("#levelChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertEqual(levels, ["학사", "대학원"])
            # 대학원 matches 석사, 박사, 석박사통합, 대학원; not 학사
            grad_check = page.evaluate("""() => ({
              ms: matchRow({ classification: ['석사'] }, { levels: ['대학원'] }),
              phd: matchRow({ classification: ['박사'] }, { levels: ['대학원'] }),
              comb: matchRow({ classification: ['석박사통합'] }, { levels: ['대학원'] }),
              grad: matchRow({ classification: ['대학원'] }, { levels: ['대학원'] }),
              ug: matchRow({ classification: ['학사'] }, { levels: ['대학원'] }),
            })""")
            self.assertEqual(grad_check, {"ms": True, "phd": True, "comb": True, "grad": True, "ug": False})

            grades = page.eval_on_selector_all("#gradeChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertNotIn("전학년 All-yr", grades)
            self.assertNotIn("0", grades)
            self.assertEqual(grades, ["1학년", "2학년", "3학년", "4학년", "5학년 +"])

            gradings = page.eval_on_selector_all("#gradingChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertIn("S+/S/U", gradings)

            # Old #period and #day selects are gone; #dayChips has 7 multi-select chips
            self.assertEqual(page.locator("#period").count(), 0)
            self.assertEqual(page.locator("select#day").count(), 0)
            days = page.eval_on_selector_all("#dayChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertEqual(days, ["월", "화", "수", "목", "금", "토", "일"])

        self._run(steps, goto=self.base)

    def test_multi_day_and_time_grid_modal_filtering_and_share_link(self) -> None:
        def steps(page):
            page.wait_for_function("() => document.querySelector('#term')?.options.length > 1")
            page.click("#filterToggle")
            page.wait_for_function("() => getComputedStyle(document.querySelector('#advFilters')).maxHeight === 'none'")
            page.select_option("#year", YEAR)
            page.select_option("#term", TERM)

            # Multi-select 월 + 수
            page.locator("#dayChips .chip-tog", has_text="월").click()
            page.locator("#dayChips .chip-tog", has_text="수").click()
            self.assertEqual(page.evaluate("() => currentFilters().days"), [0, 2])

            # Open time-grid modal and select Mon 09:00-10:00 (two 30-min cells: 540, 570)
            page.click("#timeFilterBtn")
            page.wait_for_selector("#timeModal:not(.hidden)")
            page.locator("#timeModal .tg-cell[data-key='0:540']").dispatch_event("pointerdown", {"button": 0})
            page.evaluate("() => window.dispatchEvent(new PointerEvent('pointerup'))")
            page.locator("#timeModal .tg-cell[data-key='0:570']").dispatch_event("pointerdown", {"button": 0})
            page.evaluate("() => window.dispatchEvent(new PointerEvent('pointerup'))")
            self.assertIn("월 09:00~10:00", page.text_content("#tgSummary"))
            page.click("#timeModalApply")
            page.wait_for_selector("#timeModal", state="hidden")
            self.assertIn("월 09:00~10:00", page.text_content("#timeFilterBtn"))

            # Verify matchRow semantics for overlap vs fit
            slot_check = page.evaluate("""() => {
              const monWed = { slots: [
                { day_index: 0, start_time: '09:00', end_time: '10:00' },
                { day_index: 2, start_time: '09:00', end_time: '10:00' },
              ]};
              const monOnly = { slots: [
                { day_index: 0, start_time: '09:00', end_time: '10:00' },
              ]};
              const iv = [{ day: 0, a: 540, b: 600 }];
              return {
                overlapMonWed: matchRow(monWed, { timeSlots: iv, timeMode: 'overlap' }),
                fitMonWed: matchRow(monWed, { timeSlots: iv, timeMode: 'fit' }),
                fitMonOnly: matchRow(monOnly, { timeSlots: iv, timeMode: 'fit' }),
              };
            }""")
            self.assertEqual(slot_check, {"overlapMonWed": True, "fitMonWed": False, "fitMonOnly": True})

            # Submit search & verify share link round-trip
            page.click("#searchForm button[type=submit]")
            page.wait_for_function("() => /건 검색됨/.test(document.querySelector('#resultCount')?.textContent)")
            count = page.text_content("#resultCount")
            link = page.evaluate("() => searchHash(lastFilters)")
            self.assertIn("day=0%2C2", link)
            self.assertIn("ts=0%3A540-600", link)

            page.goto("about:blank")
            page.goto(self.base + link, wait_until="domcontentloaded")
            page.wait_for_function("() => /건 검색됨/.test(document.querySelector('#resultCount')?.textContent)")
            self.assertEqual(page.text_content("#resultCount"), count)
            self.assertEqual(page.evaluate("() => currentFilters().days"), [0, 2])
            self.assertEqual(
                page.evaluate("() => currentFilters().timeSlots"),
                [{"day": 0, "a": 540, "b": 600}],
            )

            # Clear time filter
            page.click("#timeFilterClear")
            self.assertEqual(page.evaluate("() => currentFilters().timeSlots"), [])
            self.assertEqual(page.text_content("#timeFilterBtn"), "시간 설정")

        self._run(steps, goto=self.base)


if __name__ == "__main__":
    unittest.main()
