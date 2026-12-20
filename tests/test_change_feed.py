from __future__ import annotations

import json
import unittest

from _harness import WEB_ROOT, WebTestCase


TREND_DIR = WEB_ROOT / "data" / "trend"
YEAR, TERM = "2026", "U000200002U000300001"
LIVE = TREND_DIR / f"trend_{YEAR}_{TERM}.json"


def open_term(page) -> None:
    """Show the trend page for YEAR/TERM. The page opens on the site's default
    semester (config.js), which moves every term."""
    # the default semester may have no trend yet (an upcoming term), so wait for
    # the term list rather than for a loaded series
    page.wait_for_function(
        "(v) => [...(document.querySelector('#trendTerm')?.options || [])]"
        ".some((o) => o.value === v)", arg=f"{YEAR}|{TERM}", timeout=20000)
    page.select_option("#trendTerm", f"{YEAR}|{TERM}")
    page.wait_for_function(
        "([y, t]) => !!_trend.live && _trend.year === y && _trend.term === t",
        arg=[YEAR, TERM], timeout=20000)


def _decode(enc, n):
    if enc is None or isinstance(enc, int):
        return [enc] * n
    out = [None] * n
    for k in range(0, len(enc), 2):
        end = enc[k + 2] if k + 2 < len(enc) else n
        out[enc[k]:end] = [enc[k + 1]] * (end - enc[k])
    return out


def _windows_for(hours: int) -> list[dict]:
    """Live window plus the archive windows (newest first) needed to reach back
    `hours` (0 = the whole semester), oldest first."""
    index = json.loads((WEB_ROOT / "data" / "classes" / "index.json").read_text())
    entry = next(t for t in index["terms"] if t["year"] == YEAR and t["term"] == TERM)
    live = json.loads(LIVE.read_text())
    since = live["t"][-1] - hours * 3600 if hours > 0 else float("-inf")
    wins = [live]
    i = entry["trendArchives"] - 1
    while i >= 0 and wins[0]["t"][0] > since:
        path = TREND_DIR / f"trend_{YEAR}_{TERM}_w{i:03d}.json"
        wins.insert(0, json.loads(path.read_text()))
        i -= 1
    return wins


def _dense(wins: list[dict]) -> tuple[list[int], dict]:
    """Concatenate windows into dense per-class arrays. A window that did not
    collect a metric repeats the previous value; a class missing from a window
    that did is None there."""
    t = [x for w in wins for x in w["t"]]
    keys = {k for w in wins for k in w["series"]}
    out = {}
    for key in keys:
        cls = {}
        for m in "aeq":
            values, prev = [], None
            for w in wins:
                n = len(w["t"])
                if m != "q" and m not in w["m"]:
                    values += [prev] * n
                    continue
                vals = _decode(w["series"].get(key, {}).get(m), n)
                values += vals
                prev = vals[-1]
            cls[m] = values
        out[key] = cls
    return t, out


def expected_feed(hours: int, mode: str) -> list[tuple]:
    """Independent reading of the feed rule over fully decoded series: per
    class, the newest step (pass i-1 -> i, after the period's base pass) that
    qualifies; newest first."""
    t, series = _dense(_windows_for(hours))
    n, last = len(t), len(t) - 1
    base = 0
    if hours > 0:
        since = t[last] - hours * 3600
        base = max([i for i in range(n) if t[i] <= since] or [0])

    def seats(q, a):
        return None if q is None or a is None else q - a

    rows = []
    for key, s in series.items():
        a, q, e = s["a"], s["q"], s["e"]
        for i in range(last, base, -1):
            s0, s1 = seats(q[i - 1], a[i - 1]), seats(q[i], a[i])
            if mode == "open":
                ok = s0 is not None and s1 is not None and s1 > s0 and s1 > 0
            else:
                ok = any(v[i - 1] is not None and v[i] is not None and v[i] != v[i - 1]
                         for v in (a, q, e))
            if ok:
                rows.append((t[i], key, s0, s1))
                break
    rows.sort(key=lambda r: (-r[0], r[1]))
    return rows


class ChangeFeedTests(WebTestCase):
    PAGE_HASH = "#trend"

    def _run_feed(self, fn) -> None:
        def steps(page):
            open_term(page)
            fn(page)
        self._run(steps, goto=self.base)

    def test_feed_matches_an_independent_computation(self) -> None:
        def steps(page):
            self.assertTrue(page.is_visible("#trendFeed"))
            # 3 h stays inside the live window, the whole semester joins every
            # archive window; one mode each covers both modes (8 -> 2 cases, 2026-12-21)
            for hours, mode in ((3, "open"), (0, "all")):
                if True:
                    got = [tuple(r) for r in page.evaluate(
                        "async ([h, m]) => trendFeed(await feedData(h), h, m)"
                        ".map((x) => [x.at, x.key, x.s0, x.s1])",
                        [hours, mode])]
                    with self.subTest(hours=hours, mode=mode):
                        self.assertEqual(got, expected_feed(hours, mode))

        self._run_feed(steps)

    def test_a_shorter_period_is_the_head_of_a_longer_one(self) -> None:
        """The newest rows must not depend on the period chosen."""
        def steps(page):
            for mode in ("open", "all"):
                lists = page.evaluate(
                    "async (m) => { const out = [];"
                    " for (const h of [3, 24, 72, 168, 336, 0])"
                    "   out.push(trendFeed(await feedData(h), h, m).map((x) => JSON.stringify(x)));"
                    " return out; }", mode)
                for shorter, longer in zip(lists, lists[1:]):
                    with self.subTest(mode=mode, sizes=(len(shorter), len(longer))):
                        self.assertLessEqual(len(shorter), len(longer))
                        self.assertEqual(longer[:len(shorter)], shorter)

        self._run_feed(steps)

    def test_more_pages_and_older_periods_render(self) -> None:
        def steps(page):
            rows = "#trendFeedList li:not(.tf-empty)"
            page.select_option("#trendFeedMode", "all")
            page.select_option("#trendFeedHours", "0")
            page.wait_for_function(
                "() => /개 강좌 ·/.test(document.querySelector('#trendFeedMeta').textContent)",
                timeout=30000)
            total = int(page.text_content("#trendFeedMeta").split("개 강좌")[0].replace(",", ""))
            self.assertGreater(total, 100)
            self.assertEqual(page.locator(rows).count(), 50)
            page.click("#trendFeedMore")
            page.wait_for_function(f"() => document.querySelectorAll('{rows}').length === 100")
            # rows are not duplicated when a page is appended
            names = page.eval_on_selector_all(rows, "ls => ls.map((l) => l.textContent)")
            self.assertEqual(len(names), len(set(names)))
            # a new period starts from one page again, and a row opens its chart
            page.select_option("#trendFeedHours", "168")
            page.wait_for_function(
                f"() => document.querySelectorAll('{rows}').length <= 50"
                " && /개 강좌 ·/.test(document.querySelector('#trendFeedMeta').textContent)",
                timeout=30000)
            page.locator("#trendFeedList .tf-name").first.click()
            page.wait_for_function("() => !!_trend.key", timeout=10000)

        self._run_feed(steps)


class FeedRetryTests(WebTestCase):
    PAGE_HASH = "#trend"

    def test_a_dropped_archive_request_is_retried(self) -> None:
        failed = []

        def setup(page):
            def flaky(route):
                if route.request.url.endswith("_w003.json") and not failed:
                    failed.append(route.request.url)
                    route.abort("failed")          # the first attempt drops
                else:
                    route.continue_()
            page.route(f"**/data/trend/trend_{YEAR}_{TERM}_w0*.json", flaky)

        def steps(page):
            open_term(page)
            return page.evaluate("async () => (await feedData(0)).t.length")

        passes = self._run(steps, goto=self.base, setup=setup)
        self.assertEqual(len(failed), 1)
        self.assertGreater(passes, 4000)


if __name__ == "__main__":
    unittest.main()
