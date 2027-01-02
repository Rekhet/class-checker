"use strict";
// Public frontend config. SAFE TO COMMIT/SHIP — the OAuth *client_id* is public
// by design (it is sent to the browser anyway). NEVER put the client *secret*
// (google_oauth_secret.json) here or anywhere client-side.
//
// Set this for production so Google Calendar export works without a prompt:
//   window.GOOGLE_CLIENT_ID = "1234567890-abc.apps.googleusercontent.com";
// Leave empty for local/dev — app.js then prompts once and remembers it.
window.GOOGLE_CLIENT_ID = "1357339441-37gp3tq7v7bajmldkicteajonpe6jpk0.apps.googleusercontent.com";

// Default search scope on load. Empty string = 전체 All (no default).
//   year: "2026"  (any year present in the data)
//   term: "1학기" | "2학기" | "여름학기" | "겨울학기"  (or spring/fall/summer/winter,
//         or the raw 20-char term code). Applied only if that option exists.
window.SEARCH_DEFAULT_YEAR = "2027";
window.SEARCH_DEFAULT_TERM = "spring";

// Default PAGE SEMESTER (timetable toggle) on first load, before the user picks one.
// Authoritative: used even if that semester isn't in the catalog yet. Same term
// spelling as SEARCH_DEFAULT_TERM (1학기 | 2학기 | 여름학기 | 겨울학기 / spring|fall|summer|winter
// / raw 20-char code). Leave both empty to fall back to the newest catalog term.
//   Note: only applies when there's no saved choice — an existing user's stored toggle wins.
window.DEFAULT_SEMESTER_YEAR = "2027";
window.DEFAULT_SEMESTER_TERM = "spring";

// Calendar (.ics / Google Calendar) range per semester: "year|term code" -> [개강, 종강]
// ("YYYY-MM-DD"). A semester missing here starts empty and the exports ask for dates.
// 2027 1학기: add once SNU publishes the 2027 학사일정.
window.SEMESTER_DATES = {
  "2026|U000200002U000300002": ["2026-12-22", "2027-01-25"],   // 2026 겨울학기
};

// How many timetable sheets to keep in memory at once (LRU). Others are flushed to
// localStorage and loaded on demand — keeps memory bounded with many sheets. Min 2.
window.MAX_LIVE_SHEETS = 12;

// Above this many sheets, the tab strip is replaced by a compact dropdown picker
// (a 2000-tab strip is unusable + slow). Min 1.
window.SHEET_TAB_LIMIT = 20;

// Hard cap on total sheets. Blocks creating more (with a message) before localStorage
// fills up — ~1K full sheets is the safe quota ceiling (~5MB / ~2KB per sheet). Min 1.
window.MAX_SHEETS = 1000;

// Origin of the deployed syllabus-proxy Worker, no trailing slash, e.g.
//   window.SYLLABUS_PROXY = "https://syllabus-proxy.example.workers.dev";
// It backs the drawer's 원본 link (the course page on the sugang site). Empty =
// that row is hidden; the 국문/영문 file links do not depend on it.
// On local preview ports (8055/8011), point to the local syllabus-proxy relay.
window.SYLLABUS_PROXY =
  (location.hostname === "127.0.0.1" || location.hostname === "localhost") &&
  (location.port === "8055" || location.port === "8011")
    ? "http://127.0.0.1:8787"
    : "";

// Optional Google login + Supabase RLS sync (Path A: zero Edge Functions).
// Keep enabled:false until the RLS migration is applied and Google OAuth is
// configured in Supabase Dashboard. Only public values go here (never service_role).
// Example:
//   window.ACCOUNT_SYNC = {
//     enabled: true,
//     supabaseUrl: "https://fleuikujmgbimoimcufu.supabase.co",
//     publishableKey: "sb_publishable_...",
//   };
window.ACCOUNT_SYNC = window.ACCOUNT_SYNC || { enabled: false, supabaseUrl: "", publishableKey: "" };
