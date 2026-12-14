from __future__ import annotations

import json
import unittest
from urllib.parse import quote

from playwright.sync_api import sync_playwright

from _harness import WEB_ROOT, WebTestCase


LIVE = WEB_ROOT / "data" / "trend" / "trend_2026_U000200002U000300001.json"


class MobileLayoutTests(WebTestCase):
    """Phone viewport (iPhone 13): no page scrolls sideways, and the trend
    chart's axis text stays readable."""

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.key = next(iter(json.loads(LIVE.read_text())["series"]))

    def test_pages_fit_the_width_and_chart_text_is_readable(self) -> None:
        errors: list[str] = []
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            try:
                for scheme in ("light", "dark"):
                    ctx = browser.new_context(**playwright.devices["iPhone 13"],
                                              color_scheme=scheme)
                    page = ctx.new_page()
                    page.on("pageerror", lambda e: errors.append(str(e)))
                    for route in ("", "#explore", "#grad", "#trend"):
                        page.goto(self.base + route, wait_until="networkidle")
                        overflow = page.evaluate(
                            "() => document.documentElement.scrollWidth - window.innerWidth")
                        with self.subTest(scheme=scheme, route=route or "#timetable"):
                            self.assertLessEqual(overflow, 0)
                    page.goto(self.base + "#trend/" + quote("2026|U000200002U000300001", safe="")
                              + "/" + quote(self.key, safe=""), wait_until="networkidle")
                    page.wait_for_selector("#trendChart svg text", state="attached")
                    px = page.evaluate("""() => {
                      const t = document.querySelector('#trendChart svg text');
                      return t.getBoundingClientRect().height; }""")
                    self.assertGreaterEqual(px, 9, "axis labels scaled below 9 px")
                    page.locator("#trendChart svg rect").tap(position={"x": 100, "y": 60})
                    page.wait_for_selector("#trendTip:not(.hidden)")
                    ctx.close()
            finally:
                browser.close()
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
