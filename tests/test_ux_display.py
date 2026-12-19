from __future__ import annotations

import unittest

from _harness import WebTestCase, search_in_term

SPRING = ("2027", "U000200001U000300001")
FALL = ("2026", "U000200002U000300001")


class CardTests(WebTestCase):
    def test_upcoming_term_cards_show_section_and_no_zero_counts(self) -> None:
        def steps(page):
            search_in_term(page, *SPRING, "컴퓨터의 개념")
            card = page.locator("#results > li").first
            self.assertIn("분반", card.locator(".rsec").text_content())
            seats = card.locator(".rseats").text_content()
            self.assertIn("정원", seats)
            self.assertNotIn("장바구니", seats)
            self.assertNotIn("신청", seats)
            page.wait_for_function("() => document.querySelector('#termState').textContent.includes('예비 편람')")
            self.assertIn("시간 확정", page.text_content("#termState"))
        self._run(steps, goto=self.base)

    def test_timed_quick_toggle_filters_and_mirrors_the_advanced_box(self) -> None:
        def steps(page):
            search_in_term(page, *SPRING, "컴퓨터의 개념")
            before = page.locator("#results > li").count()
            page.check("#timedQuick")
            page.wait_for_function("(n) => document.querySelectorAll('#results > li').length < n", arg=before)
            self.assertTrue(page.is_checked("#timedOnly"))
            self.assertFalse(page.locator("#results .rtime", has_text="시간미정").count())
        self._run(steps, goto=self.base)


class DuplicateSectionTests(WebTestCase):
    def test_second_section_offers_swap_or_keep(self) -> None:
        def steps(page):
            search_in_term(page, *FALL, "컴퓨터의 개념")
            page.locator("#results > li").nth(0).locator(".radd").click()
            page.locator("#results > li").nth(1).locator(".radd").click()
            page.wait_for_selector("#toast.show .toast-act")
            acts = page.locator("#toast .toast-act").all_text_contents()
            self.assertTrue(any("바꾸기" in a for a in acts) and "둘 다 두기" in acts)
            page.locator("#toast .toast-act", has_text="바꾸기").click()
            page.wait_for_timeout(200)
            self.assertEqual(page.evaluate("() => timetable.length"), 1)
            self.assertIn("분반", page.text_content("#ttList"))
        self._run(steps, goto=self.base)


class SheetToolsTests(WebTestCase):
    def test_duplicate_sheet_copies_classes(self) -> None:
        def steps(page):
            search_in_term(page, *FALL, "통계")
            page.locator("#results > li").nth(0).locator(".radd").click()
            page.click("#ttSheets .tt-sheet.add:has-text('복제')")
            page.wait_for_function("() => document.querySelectorAll('#ttSheets .tt-sheet-main').length === 2")
            self.assertIn("복사", page.text_content("#activeName"))
            self.assertEqual(page.evaluate("() => timetable.length"), 1)
        self._run(steps, goto=self.base)

    def test_wishlist_is_a_tab_with_terms(self) -> None:
        def steps(page):
            search_in_term(page, *FALL, "통계")
            page.locator("#results > li").first.locator(".rwish").click()
            page.click("#wishToggle")
            self.assertTrue(page.is_visible("#wishPanel"))
            self.assertFalse(page.is_visible("#results"))
            self.assertIn("2026 2학기", page.text_content("#wishPanel .wmeta"))
            page.click("#resultsTab")
            self.assertTrue(page.is_visible("#results"))
        self._run(steps, goto=self.base)


class PhoneClashTests(WebTestCase):
    def test_clashing_blocks_stack_with_a_badge(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof switchSemester === 'function' && meta.cur")
            page.evaluate("(k) => switchSemester(k)", "|".join(FALL))
            page.evaluate("""async () => {
              const rows = await termRows('2026', 'U000200002U000300001');
              const timed = rows.filter((r) => (r.slots || []).some((s) => s.start_time === '11:00' && s.day_index === 0));
              addToTT(timed[0]); addToTT(timed[1]); }""")
            page.wait_for_selector(".ttx-block .b-clash")
            widths = page.eval_on_selector_all(".ttx-block.conflict", "bs => bs.map((b) => b.getBoundingClientRect().width)")
            self.assertTrue(widths and min(widths) > 40)
        self._run(steps, goto=self.base, viewport={"width": 390, "height": 844})


if __name__ == "__main__":
    unittest.main()
