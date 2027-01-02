from __future__ import annotations

import json
import unittest
from pathlib import Path

from tests._harness import WebTestCase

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
    def test_disabled_by_default_hides_account_box(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof ClassCheckerAccount !== 'undefined'")
            self.assertTrue(page.is_hidden("#accountBox"))
            self.assertFalse(page.evaluate("() => ClassCheckerAccount.getState().enabled"))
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
                           "picks": {SEM: "11111111-1111-4111-8111-111111111111"}},
            "grad_gyarea": {"G1": "a1"},
            "sem_dates": {SEM: ["2027-03-02", "2027-06-15"]},
        }
        pushed_sheets: list[list[dict]] = []
        pushed_profiles: list[dict] = []
        logout_called = []

        def steps(page):
            # Seed local state + PKCE verifier before page load (simulating OAuth return ?code=...)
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
                    logout_called.append(True)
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

            # ?code= must be stripped from the address bar
            self.assertNotIn("code=", page.url)

            # Merged sheets: remote "시간표 1" + remote "동일 시트" (deduped) + local renamed "시간표 1 (기기)"
            snap = page.evaluate("() => window._accountBridge.getSnapshot()")
            names = [s["name"] for s in snap["sheets"]]
            self.assertEqual(names, ["시간표 1", "동일 시트", "시간표 1 (기기)"])
            self.assertEqual([c["sbjt_cd"] for c in snap["wishlist"]], ["W_REM", "W_LOC"])
            self.assertEqual(snap["gradState"]["list"][0]["major"], "통계학과")
            self.assertTrue(snap["gradState"]["picks"].get(SEM) in [s["localId"] for s in snap["sheets"]])
            self.assertEqual(len(pushed_sheets), 1)
            self.assertEqual([r["name"] for r in pushed_sheets[0]], ["시간표 1", "동일 시트", "시간표 1 (기기)"])
            self.assertEqual(len(pushed_profiles), 1)

            # Logout clears session & remote links, but keeps all 3 local sheets & wishlist intact
            page.click("#accountLogoutBtn")
            page.wait_for_selector("#accountLoginBtn")
            after_logout = page.evaluate("() => window._accountBridge.getSnapshot()")
            self.assertEqual([s["name"] for s in after_logout["sheets"]], ["시간표 1", "동일 시트", "시간표 1 (기기)"])
            self.assertEqual(len(after_logout["wishlist"]), 2)
            self.assertEqual(page.evaluate("() => ClassCheckerAccount.getState().signedIn"), False)
            self.assertEqual(len(logout_called), 1)

        self._run(steps)


if __name__ == "__main__":
    unittest.main()
