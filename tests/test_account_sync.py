from __future__ import annotations

import json
import time
import unittest

from _harness import WebTestCase

SEM = "2027|U000200001U000300001"
SUPA = "https://mock-project.supabase.co"


def _entry(code: str, name: str, lt_no: str = "001") -> dict:
    return {
        "year": "2027",
        "term": "U000200001U000300001",
        "sbjt_cd": code,
        "lt_no": lt_no,
        "name": name,
        "professor": "김교수",
        "credits": 3,
        "slots": [{"day_index": 0, "period": 1, "start_time": "09:00", "end_time": "10:15", "room": ""}],
    }


class AccountSyncTests(WebTestCase):
    def test_disabled_by_default_hides_account_box_and_no_csp_errors(self) -> None:
        def steps(page):
            csp_errors = []
            page.on("console", lambda m: csp_errors.append(m.text) if "Content Security Policy" in m.text else None)
            page.wait_for_function("() => typeof ClassCheckerAccount !== 'undefined'")
            self.assertTrue(page.is_hidden("#accountBox"))
            self.assertFalse(page.evaluate("() => ClassCheckerAccount.getState().enabled"))
            self.assertEqual(csp_errors, [])
        self._run(steps, goto=self.base)

    def test_pkce_login_merges_per_semester_and_logout_keeps_local_sheets(self) -> None:
        remote_sheets = [
            {"id": "11111111-1111-4111-8111-111111111111", "semester": SEM, "name": "시간표 1",
             "classes": [_entry("R100", "서버 강좌")], "position": 0},
            {"id": "22222222-2222-4222-8222-222222222222", "semester": SEM, "name": "동일 시트",
             "classes": [_entry("SAME", "공통 강좌")], "position": 1},
        ]
        remote_profile = {
            "wishlist": [_entry("W_REM", "서버 찜")],
            "grad_state": {"list": [{"type": "main", "major": "통계학과", "year": "2025"}], "eng": {"0": True},
                           "tepsExempt": {"0": True},
                           "picks": {SEM: "11111111-1111-4111-8111-111111111111"}},
            "grad_gyarea": {"G1": "a1"},
            "sem_dates": {SEM: ["2027-03-02", "2027-06-15"]},
        }
        pushed_sheets: list[list[dict]] = []
        pushed_profiles: list[dict] = []
        logout_urls: list[str] = []

        def steps(page):
            page.add_init_script(f"""
                window.ACCOUNT_SYNC = {{
                    enabled: true,
                    supabaseUrl: "{SUPA}",
                    publishableKey: "sb_publishable_test"
                }};
                if (!sessionStorage.getItem("_seeded")) {{
                    sessionStorage.setItem("_seeded", "1");
                    sessionStorage.setItem("snu_account_pkce_v1", JSON.stringify({{ verifier: "test-verifier-123" }}));
                    localStorage.setItem("snu_sheets_v2", JSON.stringify({{
                        active: 0, ids: [1, 2],
                        names: {{ "1": "시간표 1", "2": "로컬 동일" }},
                        counts: {{ "1": 1, "2": 1 }},
                        sems: {{ "1": "{SEM}", "2": "{SEM}" }},
                        cur: "{SEM}", nextId: 3, seen: {{}}
                    }}));
                    localStorage.setItem("snu_sheet_1", JSON.stringify([{json.dumps(_entry("L200", "로컬 강좌"))}]));
                    localStorage.setItem("snu_sheet_2", JSON.stringify([{json.dumps(_entry("SAME", "공통 강좌"))}]));
                    localStorage.setItem("snu_wishlist", JSON.stringify([{json.dumps(_entry("W_LOC", "로컬 찜"))}]));
                }}
            """)

            def handle_supa(route):
                req = route.request
                url = req.url
                if "/auth/v1/token?grant_type=pkce" in url:
                    body = json.loads(req.post_data or "{}")
                    assert body["auth_code"] == "good-code"
                    assert body["code_verifier"] == "test-verifier-123"
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({
                        "access_token": "tok-1", "refresh_token": "ref-1", "expires_in": 3600,
                        "user": {"id": "u-1", "email": "student@snu.ac.kr"},
                    }))
                elif "/auth/v1/logout" in url:
                    logout_urls.append(url)
                    route.fulfill(status=204, body="")
                elif "/rest/v1/user_sheets" in url and req.method == "GET":
                    route.fulfill(status=200, content_type="application/json", body=json.dumps(remote_sheets))
                elif "/rest/v1/user_sheets" in url and req.method == "POST":
                    pushed_sheets.append(json.loads(req.post_data or "[]"))
                    route.fulfill(status=201, content_type="application/json", body="[]")
                elif "/rest/v1/user_profile_state" in url and req.method == "GET":
                    route.fulfill(status=200, content_type="application/json", body=json.dumps([remote_profile]))
                elif "/rest/v1/user_profile_state" in url and req.method == "POST":
                    pushed_profiles.append(json.loads(req.post_data or "{}"))
                    route.fulfill(status=201, content_type="application/json", body="[]")
                else:
                    route.fulfill(status=200, content_type="application/json", body="[]")

            page.route(f"{SUPA}/**", handle_supa)
            page.goto(f"{self.base}?code=good-code", wait_until="domcontentloaded")
            page.wait_for_function("() => document.querySelector('#accountStatus')?.textContent === '동기화됨'",
                                   timeout=15000)

            self.assertNotIn("code=", page.url)

            snap = page.evaluate("() => window._accountBridge.getSnapshot()")
            names = [s["name"] for s in snap["sheets"]]
            self.assertEqual(names, ["시간표 1", "동일 시트", "시간표 1 (기기)"])
            self.assertEqual([c["sbjt_cd"] for c in snap["wishlist"]], ["W_REM", "W_LOC"])
            self.assertEqual(snap["gradState"]["list"][0]["major"], "통계학과")
            self.assertEqual(snap["gradState"]["tepsExempt"], {"0": True})
            self.assertTrue(snap["gradState"]["picks"].get(SEM) in [s["localId"] for s in snap["sheets"]])
            self.assertEqual(len(pushed_sheets), 1)
            self.assertEqual([r["name"] for r in pushed_sheets[0]], ["시간표 1", "동일 시트", "시간표 1 (기기)"])
            self.assertEqual(len(pushed_profiles), 1)

            page.click("#accountLogoutBtn")
            page.wait_for_selector("#accountLoginBtn")
            after_logout = page.evaluate("() => window._accountBridge.getSnapshot()")
            self.assertEqual([s["name"] for s in after_logout["sheets"]], ["시간표 1", "동일 시트", "시간표 1 (기기)"])
            self.assertEqual(len(after_logout["wishlist"]), 2)
            self.assertEqual(page.evaluate("() => ClassCheckerAccount.getState().signedIn"), False)
            self.assertEqual(len(logout_urls), 1)
            self.assertIn("scope=local", logout_urls[0])

        self._run(steps)

    def test_concurrent_refresh_deduped_and_blank_grad_does_not_clobber_remote(self) -> None:
        refresh_calls = []
        remote_sheets = [
            {"id": "11111111-1111-4111-8111-111111111111", "semester": SEM, "name": "서버 시트",
             "classes": [_entry("R100", "서버 강좌")], "position": 0},
        ]
        remote_profile = {
            "wishlist": [],
            "grad_state": {"list": [{"type": "main", "major": "경제학부", "year": "2024"}],
                           "eng": {}, "tepsExempt": {"0": True}, "picks": {}},
            "grad_gyarea": {},
            "sem_dates": {},
        }

        def steps(page):
            expired_at = int(time.time()) - 120
            page.add_init_script(f"""
                window.ACCOUNT_SYNC = {{
                    enabled: true,
                    supabaseUrl: "{SUPA}",
                    publishableKey: "sb_publishable_test"
                }};
                if (!sessionStorage.getItem("_seeded")) {{
                    sessionStorage.setItem("_seeded", "1");
                    localStorage.setItem("snu_account_session_v1", JSON.stringify({{
                        access_token: "expired-tok",
                        refresh_token: "ref-1",
                        expires_at: {expired_at},
                        user: {{ id: "u-1", email: "student@snu.ac.kr" }}
                    }}));
                    // Blank placeholder created by merely visiting #grad on a new device
                    localStorage.setItem("snu_grad_state", JSON.stringify({{
                        picks: {{}}, list: [{{ type: "main", major: "", year: "" }}], eng: {{}}, tepsExempt: {{}}
                    }}));
                }}
            """)

            def handle_supa(route):
                req = route.request
                url = req.url
                if "/auth/v1/token?grant_type=refresh_token" in url:
                    refresh_calls.append(json.loads(req.post_data or "{}"))
                    route.fulfill(status=200, content_type="application/json", body=json.dumps({
                        "access_token": "fresh-tok", "refresh_token": "ref-2", "expires_in": 3600,
                        "user": {"id": "u-1", "email": "student@snu.ac.kr"},
                    }))
                elif "/rest/v1/user_sheets" in url and req.method == "GET":
                    route.fulfill(status=200, content_type="application/json", body=json.dumps(remote_sheets))
                elif "/rest/v1/user_profile_state" in url and req.method == "GET":
                    route.fulfill(status=200, content_type="application/json", body=json.dumps([remote_profile]))
                else:
                    route.fulfill(status=201, content_type="application/json", body="[]")

            page.route(f"{SUPA}/**", handle_supa)
            page.goto(self.base, wait_until="domcontentloaded")
            page.wait_for_function("() => document.querySelector('#accountStatus')?.textContent === '동기화됨'",
                                   timeout=15000)

            # Promise.all([user_sheets, user_profile_state]) must trigger ONLY ONE refresh POST.
            self.assertEqual(len(refresh_calls), 1)
            snap = page.evaluate("() => window._accountBridge.getSnapshot()")
            self.assertEqual(snap["gradState"]["list"][0]["major"], "경제학부")
            self.assertEqual(snap["gradState"]["tepsExempt"], {"0": True})

        self._run(steps)

    def test_no_implicit_delete_on_push_and_4xx_stops_retry_and_self_delete_works(self) -> None:
        delete_urls: list[str] = []
        post_sheet_calls = []
        rpc_delete_calls = []
        fail_sheet_post = [False]

        remote_sheets = [
            {"id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "semester": SEM, "name": "시트 A",
             "classes": [_entry("A100", "강좌 A")], "position": 0},
        ]

        def steps(page):
            future_at = int(time.time()) + 3600
            page.add_init_script(f"""
                window.ACCOUNT_SYNC = {{
                    enabled: true,
                    supabaseUrl: "{SUPA}",
                    publishableKey: "sb_publishable_test"
                }};
                if (!sessionStorage.getItem("_seeded")) {{
                    sessionStorage.setItem("_seeded", "1");
                    localStorage.setItem("snu_account_session_v1", JSON.stringify({{
                        access_token: "tok-ok",
                        refresh_token: "ref-ok",
                        expires_at: {future_at},
                        user: {{ id: "u-1", email: "student@snu.ac.kr" }}
                    }}));
                }}
            """)

            def handle_supa(route):
                req = route.request
                url = req.url
                if "/rest/v1/user_sheets" in url and req.method == "GET":
                    route.fulfill(status=200, content_type="application/json", body=json.dumps(remote_sheets))
                elif "/rest/v1/user_sheets" in url and req.method == "DELETE":
                    delete_urls.append(url)
                    route.fulfill(status=204, body="")
                elif "/rest/v1/user_sheets" in url and req.method == "POST":
                    post_sheet_calls.append(1)
                    if fail_sheet_post[0]:
                        route.fulfill(status=400, content_type="application/json",
                                      body=json.dumps({"code": "P0001", "message": "sheet_limit_exceeded"}))
                    else:
                        route.fulfill(status=201, content_type="application/json", body="[]")
                elif "/rest/v1/user_profile_state" in url and req.method == "GET":
                    route.fulfill(status=200, content_type="application/json", body="[]")
                elif "/rest/v1/rpc/delete_my_account" in url and req.method == "POST":
                    rpc_delete_calls.append(True)
                    route.fulfill(status=204, body="")
                else:
                    route.fulfill(status=201, content_type="application/json", body="[]")

            page.route(f"{SUPA}/**", handle_supa)
            page.goto(self.base, wait_until="domcontentloaded")
            page.wait_for_function("() => document.querySelector('#accountStatus')?.textContent === '동기화됨'",
                                   timeout=15000)

            # Even if another device creates a new sheet on remote later, pushing must NEVER emit implicit DELETE.
            self.assertEqual(delete_urls, [])

            # Permanent 400 (P0001) on sheet push must NOT enter an infinite retry loop.
            fail_sheet_post[0] = True
            before = len(post_sheet_calls)
            page.click("#ttSheets .tt-sheet.add")
            page.wait_for_function("() => document.querySelector('#accountStatus')?.textContent === '동기화 재시도 필요'",
                                   timeout=8000)
            after_err = len(post_sheet_calls)
            self.assertEqual(after_err, before + 1)
            page.wait_for_timeout(2200)
            self.assertEqual(len(post_sheet_calls), after_err)

            # Self-service account deletion invokes RPC, signs out, and preserves local sheets.
            page.click("#accountDeleteBtn")
            page.wait_for_selector("dialog.confirm-modal[open]")
            page.click("dialog.confirm-modal .confirm-ok")
            page.wait_for_selector("#accountLoginBtn")
            self.assertEqual(len(rpc_delete_calls), 1)
            self.assertFalse(page.evaluate("() => ClassCheckerAccount.getState().signedIn"))
            snap = page.evaluate("() => window._accountBridge.getSnapshot()")
            self.assertGreaterEqual(len(snap["sheets"]), 1)

        self._run(steps)

    def test_oauth_error_and_expired_pkce_are_rejected(self) -> None:
        token_calls = []

        def steps(page):
            stale_ms = int((time.time() - 900) * 1000)
            page.add_init_script(f"""
                window.ACCOUNT_SYNC = {{
                    enabled: true,
                    supabaseUrl: "{SUPA}",
                    publishableKey: "sb_publishable_test"
                }};
                if (!sessionStorage.getItem("_seeded_stale")) {{
                    sessionStorage.setItem("_seeded_stale", "1");
                    sessionStorage.setItem("snu_account_pkce_v1", JSON.stringify({{
                        verifier: "expired-verifier",
                        createdAt: {stale_ms}
                    }}));
                }}
            """)
            page.route(f"{SUPA}/**", lambda r: (token_calls.append(r.request.url), r.fulfill(status=200, body="{}")))
            page.goto(f"{self.base}?code=stale-code", wait_until="domcontentloaded")
            page.wait_for_selector("#accountLoginBtn")
            self.assertNotIn("code=", page.url)
            self.assertEqual(token_calls, [])
            self.assertFalse(page.evaluate("() => ClassCheckerAccount.getState().signedIn"))

            page.goto(f"{self.base}?error=access_denied&error_description=cancelled", wait_until="domcontentloaded")
            page.wait_for_selector("#accountLoginBtn")
            self.assertNotIn("error=", page.url)
            self.assertFalse(page.evaluate("() => ClassCheckerAccount.getState().signedIn"))

        self._run(steps)


if __name__ == "__main__":
    unittest.main()
