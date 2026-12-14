from __future__ import annotations

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading
import unittest

from playwright.sync_api import sync_playwright

WEB_ROOT = Path(__file__).resolve().parents[1]


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class WebTestCase(unittest.TestCase):
    PAGE_HASH = ""

    @classmethod
    def setUpClass(cls) -> None:
        handler = partial(QuietHandler, directory=str(WEB_ROOT))
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"
        cls.root = cls.base_url + "/"
        cls.base = cls.base_url + "/index.html" + cls.PAGE_HASH

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def _run(
        self,
        fn,
        *,
        goto: str | None = None,
        wait_until: str = "domcontentloaded",
        setup=None,
        **ctx,
    ):
        errors: list[str] = []
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            try:
                page = browser.new_page(**ctx)
                page.on("pageerror", lambda e: errors.append(str(e)))
                if setup is not None:
                    setup(page)
                if goto is not None:
                    page.goto(goto, wait_until=wait_until)
                result = fn(page)
            finally:
                browser.close()
        self.assertEqual(errors, [], f"page errors: {errors}")
        return result


def search_in_term(
    page,
    year: str,
    term: str,
    name: str,
    *,
    checkbox: tuple[str, bool] | None = None,
) -> list[str]:
    """Run a search on the loaded timetable page; return the result-card names."""
    page.wait_for_function(
        "() => document.querySelector('#term')?.options.length > 1",
        timeout=10000,
    )
    page.select_option("#year", year)
    page.select_option("#term", term)
    page.fill("#name", name)
    if checkbox is not None:
        selector, checked = checkbox
        if not page.evaluate(
            "() => document.querySelector('#advFilters').classList.contains('open')"
        ):
            page.click("#filterToggle")
        # the panel expands with a max-height transition; clicking mid-animation
        # can land on a moving target
        page.wait_for_function(
            "() => getComputedStyle(document.querySelector('#advFilters')).maxHeight === 'none'",
            timeout=5000,
        )
        page.set_checked(selector, checked)
    page.evaluate("() => { document.querySelector('#resultCount').textContent = ''; }")
    page.click("#searchForm button[type=submit]")
    page.wait_for_function(
        "() => document.querySelector('#resultCount').textContent.includes('검색됨')",
        timeout=10000,
    )
    return page.eval_on_selector_all(
        "#results .rname",
        "nodes => nodes.map(n => n.childNodes[0].textContent)",
    )
