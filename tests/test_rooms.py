from __future__ import annotations

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import threading
import unittest

from playwright.sync_api import sync_playwright


WEB_ROOT = Path(__file__).resolve().parents[1]
SCRAPER = WEB_ROOT.parent
FIXTURE = SCRAPER / "tests" / "fixtures" / "room_names.json"
YEAR, TERM = "2026", "U000200002U000300001"


def expected_free(day, a, b, campus, building="", past=True):
    sys.path.insert(0, str(SCRAPER))
    from scraper.rooms import normalize_room
    rows = json.loads((WEB_ROOT / f"data/classes/{YEAR}_{TERM}.json").read_text())
    busy, cur = set(), set()
    for c in rows:
        for s in c.get("slots") or []:
            if s.get("day_index") is None or not s.get("start_time") or not s.get("room"):
                continue
            for raw in s["room"].split("/"):
                r = normalize_room(raw)
                if not r:
                    continue
                cur.add(r)
                sa, sb = (int(t[:2]) * 60 + int(t[3:]) for t in (s["start_time"], s["end_time"]))
                if s["day_index"] == day and sa < b and sb > a:
                    busy.add(r.key)
    pool = json.loads((WEB_ROOT / "data/classes/rooms-index.json").read_text())["rooms"]
    keys = {r.key for r in cur if r.key not in busy}
    if past:
        keys |= {f"{p[0]}|{p[2]}" for p in pool} - {r.key for r in cur}

    def ok(k):
        camp, name = k.split("|")
        rr = normalize_room(("#" if camp == "연건" else "*" if camp == "평창" else "") + name)
        return camp == campus and (not building or rr.building == building
                                   or rr.building.startswith(building + "-"))
    return sorted(k for k in keys if ok(k))


class _Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class RoomsDataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        handler = partial(_Quiet, directory=str(WEB_ROOT))
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}/index.html#rooms"

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def _run(self, steps, color_scheme=None) -> None:
        errors: list[str] = []
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            try:
                page = browser.new_page(color_scheme=color_scheme)
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.goto(self.base, wait_until="domcontentloaded")
                page.wait_for_function("() => typeof normRoom === 'function'", timeout=20000)
                # The finder defaults to the site's semester (config.js), which moves
                # every term; pin the term the expectations are computed from.
                page.wait_for_function(
                    "(v) => [...(document.querySelector('#roomTerm')?.options || [])]"
                    ".some((o) => o.value === v)", arg=f"{YEAR}|{TERM}", timeout=20000)
                page.select_option("#roomTerm", f"{YEAR}|{TERM}")
                steps(page)
            finally:
                browser.close()
        self.assertEqual(errors, [])

    def test_js_normalizer_matches_the_shared_fixture(self) -> None:
        if not FIXTURE.exists():
            self.skipTest("scraper checkout not next to web/")
        cases = json.loads(FIXTURE.read_text(encoding="utf-8"))

        def steps(page):
            got = page.evaluate("(cs) => cs.map((c) => { const r = normRoom(c.raw);"
                                " return [r.campus, r.building, r.name]; })", cases)
            self.assertEqual(got, [[c["campus"], c["building"], c["name"]] for c in cases])
            self.assertIsNone(page.evaluate("normRoom('#')"))
        self._run(steps)

    def test_rooms_index_loads(self) -> None:
        def steps(page):
            n = page.evaluate("async () => (await roomsIndex()).length")
            self.assertEqual(n, len(json.loads((WEB_ROOT / "data/classes/rooms-index.json")
                                               .read_text())["rooms"]))
        self._run(steps)

    def test_free_rooms_match_an_independent_computation(self) -> None:
        queries = [(1, 18 * 60, 21 * 60, "관악", ""), (0, 9 * 60, 10 * 60 + 30, "관악", "24"),
                   (2, 13 * 60, 15 * 60, "연건", "")]

        def steps(page):
            for day, a, b, campus, bld in queries:
                got = page.evaluate(
                    """async ([day, a, b, campus, building]) => {
                      const m = roomMeetings(await termRows('2026', 'U000200002U000300001'));
                      return freeRooms(m, await roomsIndex(), {day, a, b, campus, building, past: true})
                        .map((f) => f.room.key).sort(); }""", [day, a, b, campus, bld])
                with self.subTest(q=(day, a, b, campus, bld)):
                    self.assertEqual(got, expected_free(day, a, b, campus, bld))
        self._run(steps)

    def test_finder_lists_the_same_rooms_grouped_by_building(self) -> None:
        def steps(page):
            page.wait_for_function("() => /빈 강의실/.test(document.querySelector('#roomsSummary').textContent)")
            page.select_option("#roomDay", "1"); page.select_option("#roomFrom", str(18 * 60))
            page.select_option("#roomTo", str(21 * 60))
            page.wait_for_timeout(200)
            names = page.eval_on_selector_all("#roomsResults .room-row a", "ns => ns.map(n => n.dataset.key)")
            self.assertEqual(sorted(names), expected_free(1, 18 * 60, 21 * 60, "관악"))
            self.assertIn(f"빈 강의실 {len(names)}개", page.text_content("#roomsSummary"))
            self.assertEqual(page.locator("details.room-bld[open]").count(), 3)
        self._run(steps)

    def test_campus_change_clears_the_building(self) -> None:
        def steps(page):
            page.fill("#roomBuilding", "24")
            page.select_option("#roomCampus", "연건")
            self.assertEqual(page.input_value("#roomBuilding"), "")
            page.wait_for_timeout(200)
            self.assertGreater(page.locator("#roomsResults .room-row").count(), 0)
        self._run(steps)

    def test_a_term_without_rooms_says_so(self) -> None:
        def steps(page):
            page.select_option("#roomTerm", "2027|U000200001U000300001")
            page.wait_for_function("() => /공개되지 않았습니다/.test(document.querySelector('#roomsSummary').textContent)")
            self.assertEqual(page.locator("#roomsResults .room-row").count(), 0)
        self._run(steps)

    def test_phone_width_has_no_horizontal_scroll(self) -> None:
        def steps(page):
            page.set_viewport_size({"width": 390, "height": 800})
            page.wait_for_timeout(300)
            self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), 390)
        self._run(steps)

    def test_week_shows_the_rooms_meetings_and_shared_rooms(self) -> None:
        rows = json.loads((WEB_ROOT / f"data/classes/{YEAR}_{TERM}.json").read_text())
        # 222-216 has no two-room meeting in this data, so use a Gwanak room that does
        room = next(r.split("/")[0] for c in rows for s in c["slots"]
                    for r in [s.get("room") or ""] if "/" in r and r[0] not in "#*"
                    and s.get("day_index") is not None and s.get("start_time"))

        def steps(page):
            page.evaluate("(r) => { location.hash = 'room/' + encodeURIComponent(r); }", room)
            page.wait_for_selector("#roomGrid .ttx-block")
            blocks = page.locator("#roomGrid .ttx-block:not(.preview)").count()
            want = sum(1 for c in rows for s in c["slots"] if s.get("day_index") is not None
                       and s.get("start_time") and room in (s.get("room") or "").split("/"))
            self.assertEqual(blocks, want)
            self.assertIn("동시 사용", page.text_content("#roomGrid"))
            page.locator("#roomGrid .ttx-block").first.click()
            page.wait_for_selector("#detailTitle")
        self._run(steps)

    def test_class_detail_room_links_to_the_week(self) -> None:
        def steps(page):
            rows = json.loads((WEB_ROOT / f"data/classes/{YEAR}_{TERM}.json").read_text())
            c = next(x for x in rows if x.get("room") and "/" not in x["room"] and not x["room"][0] in "#*")
            param = f"{YEAR}|{TERM}/{c['sbjt_cd']}({c['lt_no']})"
            page.evaluate("(p) => { location.hash = 'class/' + encodeURIComponent(p); }", param)
            page.wait_for_selector(".d-grid .room-link")
            page.locator(".d-grid .room-link").first.click()
            page.wait_for_function("() => location.hash.startsWith('#room/')")
        self._run(steps)

    def test_week_grid_shows_the_whole_finder_window(self) -> None:
        rows = json.loads((WEB_ROOT / f"data/classes/{YEAR}_{TERM}.json").read_text())
        ends: dict[str, int] = {}
        for c in rows:
            for s in c["slots"]:
                r = s.get("room") or ""
                if r and "/" not in r and r[0] not in "#*" and s.get("start_time") and s.get("day_index") is not None:
                    ends[r] = max(ends.get(r, 0), int(s["end_time"][:2]) * 60 + int(s["end_time"][3:]))
        room = next(r for r, e in sorted(ends.items()) if e <= 18 * 60)

        def steps(page):
            page.wait_for_function("() => /빈 강의실/.test(document.querySelector('#roomsSummary').textContent)")
            page.select_option("#roomDay", "1"); page.select_option("#roomFrom", str(18 * 60))
            page.select_option("#roomTo", str(21 * 60))
            page.evaluate("(r) => { location.hash = 'room/' + encodeURIComponent(r); }", room)
            page.wait_for_selector("#roomGrid .ttx-window")
            h = page.evaluate("document.querySelector('#roomGrid .ttx-window').getBoundingClientRect().height")
            self.assertAlmostEqual(h, 3 * page.evaluate("HOUR_PX"), delta=1)
        self._run(steps)

    def test_phone_nav_is_one_scrollable_row_in_order(self) -> None:
        def steps(page):
            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_selector("#topnav .nav-link")
            tops = page.eval_on_selector_all("#topnav .nav-link", "ns => ns.map(n => n.offsetTop)")
            self.assertEqual(len(set(tops)), 1)
            self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), 390)
            names = page.eval_on_selector_all("#topnav .nav-link", "ns => ns.map(n => n.textContent.trim())")
            self.assertEqual(names, ["시간표", "강의탐색", "인원 추이", "강의실", "졸업요건 (demo)"])
            page.evaluate("location.hash = 'grad'")
            page.evaluate("document.fonts.ready.then(() => 0)")   # widths settle after web fonts
            page.wait_for_timeout(300)
            box = page.evaluate("""() => { const a = document.querySelector('#topnav .nav-link.active').getBoundingClientRect();
              const n = document.querySelector('#topnav').getBoundingClientRect();
              return [a.left, a.right, n.left, n.right]; }""")
            self.assertGreaterEqual(box[0], box[2] - 1)
            self.assertLessEqual(box[1], box[3] + 1)
        self._run(steps)

    def test_room_controls_match_the_site_control_style(self) -> None:
        props = ["fontFamily", "fontSize", "padding", "borderTopColor", "borderTopWidth",
                 "borderRadius", "backgroundColor", "color"]
        read = """([sel, props]) => { const e = document.querySelector(sel);
            const cs = getComputedStyle(e); return props.map(p => cs[p]); }"""

        def steps_for(scheme):
            def steps(page):
                page.evaluate("() => { location.hash = 'trend'; }")
                page.wait_for_selector(".trend-feed-ctl select", state="attached")
                want = page.evaluate(read, [".trend-feed-ctl select", props])
                page.evaluate("() => { location.hash = 'rooms'; }")
                page.wait_for_function(
                    "() => document.querySelector('#roomsSummary')"
                    " && document.querySelector('#roomsSummary').textContent.includes('빈 강의실')",
                    timeout=20000)
                for sel in ("#roomTerm", "#roomCampus", "#roomDay", "#roomFrom", "#roomTo",
                            "#roomBuilding"):
                    self.assertEqual(page.evaluate(read, [sel, props]), want, f"{scheme} {sel}")
                page.evaluate("() => { location.hash = 'room/86-206'; }")
                page.wait_for_selector("#roomGrid .ttx-block")
                self.assertEqual(page.evaluate(read, ["#roomHead select", props]), want,
                                 f"{scheme} #roomHead select")
            return steps

        for scheme in ("light", "dark"):
            self._run(steps_for(scheme), color_scheme=scheme)
