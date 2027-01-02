"use strict";

const DAYS = ["월", "화", "수", "목", "금", "토", "일"];   // 0..6
const DAY_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const PERIODS = Array.from({ length: 14 }, (_, i) => i); // 0..13 -> 08:00..21:00
// proportional timetable geometry
const HOUR_PX = 54;          // vertical px per hour
const toMin = (hhmm) => {
  const [h, m] = String(hhmm || "0:0").split(":").map(Number);
  return h * 60 + m;
};
const TT_KEY = "snu_tt_v1";          // legacy single-timetable storage (migrated)
const SHEETS_KEY = "snu_sheets_v1";  // multiple named timetables
// SNU term codes (cmmnCd) are year-independent, so year and semester are chosen
// separately everywhere; this maps a term code to its semester-only label.
const SEMESTER_LABEL = {
  "U000200001U000300001": "1학기 Spring",
  "U000200002U000300001": "2학기 Fall",
  "U000200001U000300002": "여름학기 Summer",
  "U000200002U000300002": "겨울학기 Winter",
};
const ADMIN_TERMS = Object.entries(SEMESTER_LABEL)
  .map(([code, label]) => ({ code, label }));
const PALETTE = Array.from({ length: 10 }, (_, i) => `var(--course-${i})`);
// Independent Light PNG export theme (Option C Graphite & Teal — consistent regardless of screen dark mode)
const PNG_THEME = {
  paper: "#FFFFFF", ink: "#1B1E22", muted: "#4E545C", faint: "#60666F", meta: "#383E46",
  grid: "#DCDCE0", halfGrid: "#EFEFF2", conflict: "#A62E3E", warning: "#874C0A", removedBg: "#EDEDEF",
  course: ["#3873AB", "#A26910", "#117970", "#97557F", "#7055AB",
    "#B35531", "#507932", "#A73F54", "#137598", "#65717F"],
  courseBg: ["#E2F0FF", "#FFF0C9", "#D8F5ED", "#FAE4F2", "#EFE8FF",
    "#FFE7D7", "#E8F5D6", "#FFE2E5", "#D9F4FC", "#E8EDF4"],
};

// Sheets are id-keyed: lightweight metadata (names/counts/order) for ALL sheets,
// but each sheet's class list lives in its own localStorage key and is loaded on
// demand into an LRU cache (so 1000s of sheets don't serialize/hold all at once).
const META_KEY = "snu_sheets_v2";
const WISHLIST_KEY = "snu_wishlist";
const SHEET_PREFIX = "snu_sheet_";
const MAX_LIVE_SHEETS = Math.max(2, window.MAX_LIVE_SHEETS || 12);   // configurable
const SHEET_TAB_LIMIT = Math.max(1, window.SHEET_TAB_LIMIT || 20);   // above this -> picker, not tabs
const MAX_SHEETS = Math.max(1, window.MAX_SHEETS || 1000);           // hard cap on sheet count
let meta = { active: 0, ids: [], names: {}, counts: {}, nextId: 1, seen: {}, cur: null, sems: {} };
const liveSheets = new Map();   // id -> classes[]; insertion order = LRU (oldest first)
let _quotaWarned = false;       // declared before initSheets() runs (it writes to storage)
const _saveMeta = _rafCoalesce(_saveMetaNow);
let timetable = initSheets();   // active sheet's classes (=== liveSheets.get(activeId()))
let wishlist = _loadWishlist(); // bookmarked classes (not on any sheet), persisted
const _undo = {}, _redo = {};   // per-sheet edit history (in-memory, sheet id -> [snapshots])
let hoverPreview = null;   // ghost preview of a hovered search result

// ---------- utils ----------
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  // aria-*, data-* and role are attributes, not properties: Object.assign put
  // them on the JS object where assistive technology never saw them.
  for (const [k, v] of Object.entries(props)) {
    if (k === "role" || k.startsWith("aria-") || k.startsWith("data-")) e.setAttribute(k, v);
    else e[k] = v;
  }
  for (const k of kids) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};
// Decorative strokes share the control's foreground in both themes.
const iconPaths = {
  system: "M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 18v3m-4 0h8",
  light: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  dark: "M21 13A9 9 0 0 1 11 3a9.2 9.2 0 1 0 10 10Z",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6",
  undo: "M9 5 3 11l6 6M4 11h10a7 7 0 0 1 7 7v1",
  edit: "M4 16 17 3l4 4L8 20l-5 1 1-5ZM14 6l4 4",
  close: "M6 6l12 12M18 6 6 18",
  plus: "M12 4v16M4 12h16",
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
  star: "m12 2 3 6.4 7 1-5 5 1.2 7L12 18l-6.2 3.4L7 14.4l-5-5 7-1Z",
  check: "M4 12l5 5L20 6",
  bell: "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21a2.5 2.5 0 0 0 4 0",
  bellOff: "M3 3l18 18M6.3 6.3A6 6 0 0 0 6 8c0 7-3 7-3 9h14M9.4 2.6A6 6 0 0 1 18 8c0 2.5.4 4.2 1 5.4M10 21a2.5 2.5 0 0 0 4 0",
  warning: "M10.3 4.4a2 2 0 0 1 3.4 0l8 13.6a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3l8-13.6ZM12 9v4m0 3v.3",
  circle: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z",
  circleCheck: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6",
  circleX: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 9l6 6m0-6-6 6",
  circleMinus: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12h8",
  arrowLeft: "M20 12H4m7-7-7 7 7 7",
  arrowRight: "M4 12h16m-7-7 7 7-7 7",
  arrowUp: "M12 20V4m-7 7 7-7 7 7",
  arrowDown: "M12 4v16m-7-7 7 7 7-7",
  chevronLeft: "M15 5l-7 7 7 7",
  chevronRight: "M9 5l7 7-7 7",
  chevronDown: "M5 9l7 7 7-7",
  external: "M14 3h7v7M21 3 10 14M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
  trash: "M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7",
};
function icon(name, size) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.classList.add("ui-icon");
  if (size) svg.classList.add(size);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", iconPaths[name]);
  svg.append(path);
  return svg;
}
// Keyboard parity for a clickable non-button element: focusable, announced as
// a button, and Enter/Space act like a click.
function activatable(node, label) {
  node.tabIndex = 0;
  if (!node.hasAttribute("role")) node.setAttribute("role", "button");
  if (label) node.setAttribute("aria-label", label);
  node.addEventListener("keydown", (e) => {
    if (e.target !== node || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    node.click();
  });
  return node;
}
async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok && r.status !== 409) throw new Error(`${r.status}`);
  return r.json();
}
function _rafCoalesce(fn) {
  let id = 0;
  const run = () => { id = 0; fn(); };
  const schedule = () => { if (!id) id = requestAnimationFrame(run); };
  schedule.flush = () => { if (id) { cancelAnimationFrame(id); run(); } };
  return schedule;
}
function _loadScript(src, isReady, errMsg, {
  async: isAsync = false, defer = false, integrity = "", crossOrigin = "", referrerPolicy = "",
} = {}) {
  return new Promise((res, rej) => {
    if (isReady()) return res(isReady());
    const s = document.createElement("script");
    s.src = src;
    if (isAsync) s.async = true;
    if (defer) s.defer = true;
    if (integrity) s.integrity = integrity;
    if (crossOrigin) s.crossOrigin = crossOrigin;
    if (referrerPolicy) s.referrerPolicy = referrerPolicy;
    s.onload = () => {
      const ready = isReady();
      if (ready) res(ready);
      else { s.remove(); rej(new Error(errMsg)); }
    };
    s.onerror = () => { s.remove(); rej(new Error(errMsg)); };
    document.head.appendChild(s);
  });
}
const _jsonCache = new Map();
const _jsonPending = new Map();
async function _fetchJson(url, validate, { label = url, fetchOpts, source } = {}) {
  const r = await fetch(url, fetchOpts);
  if (!r.ok) throw new Error(`${label} HTTP ${r.status}`);
  const raw = await r.json();
  return validate ? validate(raw, source) : raw;
}
async function _cachedJson(key, url, validate, { label = key, fetchOpts, source, fallback, log = "warn", formatError } = {}) {
  if (_jsonCache.has(key)) return _jsonCache.get(key);
  if (_jsonPending.has(key)) return _jsonPending.get(key);
  const p = (async () => {
    try {
      const val = await _fetchJson(url, validate, { label, fetchOpts, source });
      _jsonCache.set(key, val);
      return val;
    } catch (e) {
      console[log](formatError ? formatError(e) : `${source || label} rejected: ${e.message}`);
      return typeof fallback === "function" ? fallback() : fallback;
    } finally {
      _jsonPending.delete(key);
    }
  })();
  _jsonPending.set(key, p);
  return p;
}
function shortTermLabel(term, { fallback = true } = {}) {
  const lbl = SEMESTER_LABEL[term] || (fallback ? (term || "") : "");
  return lbl.split(" ")[0];
}

// ---------- JSON boundary validation ----------
// Static JSON is the application's data API. Keep validation local and dependency-free:
// reject malformed collection-level payloads, discard malformed catalog rows, and never
// let untrusted values reach HTML markup or SVG attributes. There are deliberately no
// payload-size or array-length limits here; published data may grow normally.
function _isRecord(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function _isString(v) { return typeof v === "string"; }
function _isBool(v) { return typeof v === "boolean"; }
function _isFiniteNumber(v) { return typeof v === "number" && Number.isFinite(v); }
function _isInteger(v) { return Number.isInteger(v); }
function _isNonNegInt(v) { return _isInteger(v) && v >= 0; }
function _isNonNegNum(v) { return _isFiniteNumber(v) && v >= 0; }
function _isNullable(v, predicate) { return v == null || predicate(v); }
function _safeJsonFile(v) {
  return _isString(v) && /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(v) && !v.includes("..");
}
function _jsonError(source, detail) { return new Error(`${source}: ${detail}`); }
function _assertJson(ok, source, detail) { if (!ok) throw _jsonError(source, detail); }
function _validStringArray(v) { return Array.isArray(v) && v.every(_isString); }
function _optionalStringArray(v) { return v == null || _validStringArray(v); }
function _validateCourseRule(v, source = "course rule") {
  if (!_isRecord(v)) return `${source} must be an object`;
  if (!_isString(v.name)) return `${source}.name must be a string`;
  if (!_isNullable(v.code, _isString)) return `${source}.code must be a string or null`;
  if (!_isNullable(v.credits, _isFiniteNumber)) return `${source}.credits must be a number or null`;
  if (!_isNullable(v.dept, _isString)) return `${source}.dept must be a string or null`;
  return null;
}
function _validateCourseRules(v, source = "course rules") {
  if (v == null) return null;
  if (!Array.isArray(v)) return `${source} must be an array`;
  for (let i = 0; i < v.length; i++) {
    const error = _validateCourseRule(v[i], `${source}[${i}]`);
    if (error) return error;
  }
  return null;
}
function _validateRequiredGroup(v, source = "required group") {
  if (!_isRecord(v)) return `${source} must be an object`;
  if (!_isNullable(v.label, _isString)) return `${source}.label must be a string`;
  if (!_isNullable(v.min_courses, _isNonNegInt))
    return `${source}.min_courses must be a non-negative integer`;
  if (!_isNullable(v.min_credits, _isNonNegNum))
    return `${source}.min_credits must be a non-negative number`;
  return _validateCourseRules(v.pool, `${source}.pool`);
}
function _validateRequiredSpec(v, source = "required specification") {
  if (v == null) return null;
  if (!_isRecord(v)) return `${source} must be an object`;
  for (const key of ["all", "pool"]) {
    const error = _validateCourseRules(v[key], `${source}.${key}`);
    if (error) return error;
  }
  for (const key of ["groups", "choose"]) {
    if (v[key] == null) continue;
    if (!Array.isArray(v[key])) return `${source}.${key} must be an array`;
    for (let i = 0; i < v[key].length; i++) {
      const error = _validateRequiredGroup(v[key][i], `${source}.${key}[${i}]`);
      if (error) return error;
    }
  }
  if (!_isNullable(v.label, _isString)) return `${source}.label must be a string`;
  if (!_isNullable(v.note, _isString)) return `${source}.note must be a string`;
  if (!_isNullable(v.min_courses, _isNonNegInt))
    return `${source}.min_courses must be a non-negative integer`;
  if (!_isNullable(v.min_credits, _isNonNegNum))
    return `${source}.min_credits must be a non-negative number`;
  return null;
}
function _validateSelectRequired(v, source = "select-required specification") {
  if (v == null) return null;
  if (!_isRecord(v)) return `${source} must be an object`;
  if (!_isNullable(v.label, _isString)) return `${source}.label must be a string`;
  if (!_isNullable(v.min_slots, _isNonNegInt))
    return `${source}.min_slots must be a non-negative integer`;
  if (!_isNullable(v.min_credits, _isNonNegNum))
    return `${source}.min_credits must be a non-negative number`;
  if (v.slots == null) return null;
  if (!Array.isArray(v.slots)) return `${source}.slots must be an array`;
  for (let i = 0; i < v.slots.length; i++) {
    const slot = v.slots[i];
    if (!_isRecord(slot) || !_isString(slot.name) || !_validStringArray(slot.codes))
      return `${source}.slots[${i}] must contain a name and string code array`;
  }
  return null;
}
function _validateMatchRule(v, source = "match rule") {
  if (v == null) return null;
  if (!_isRecord(v) || !_validStringArray(v.departments) || !_validStringArray(v.classifications))
    return `${source} must contain department and classification string arrays`;
  for (const key of ["code_prefixes", "colleges"])
    if (!_optionalStringArray(v[key])) return `${source}.${key} must be an array of strings`;
  return null;
}
function _validateExternalRecognition(v, source = "external recognition") {
  if (v == null) return null;
  if (!_isRecord(v)) return `${source} must be an object`;
  const courses = _validateCourseRules(v.courses, `${source}.courses`);
  if (courses) return courses;
  for (const key of ["code_prefixes", "colleges", "depts"])
    if (!_optionalStringArray(v[key])) return `${source}.${key} must be an array of strings`;
  if (!_isNullable(v.any_dept, _isBool)) return `${source}.any_dept must be boolean`;
  if (!_isNullable(v.approval_max_credits, _isFiniteNumber))
    return `${source}.approval_max_credits must be a number`;
  if (!_isNullable(v.note, _isString)) return `${source}.note must be a string`;
  return null;
}
function _validateSuri(v, source = "suri rule") {
  if (v == null) return null;
  if (!_isRecord(v) || !Array.isArray(v.seq)) return `${source}.seq must be an array`;
  const seq = _validateCourseRules(v.seq, `${source}.seq`);
  if (seq) return seq;
  return v.combined == null ? null : _validateCourseRule(v.combined, `${source}.combined`);
}
function _validateTrack(v, source = "track") {
  if (!_isRecord(v)) return `${source} must be an object`;
  for (const key of ["key", "name"])
    if (!_isString(v[key])) return `${source}.${key} must be a string`;
  for (const key of ["major_min_credits", "select_min", "required_credits", "recog_max",
    "recog_max_courses", "english_min_courses"])
    if (!_isNullable(v[key], _isFiniteNumber)) return `${source}.${key} must be a number`;
  if (!_isNullable(v.general, _isBool)) return `${source}.general must be boolean`;
  if (!_isNullable(v.suri_sub, _isBool)) return `${source}.suri_sub must be boolean`;
  const required = _validateRequiredSpec(v.required, `${source}.required`);
  if (required) return required;
  return _validateSelectRequired(v.select_required, `${source}.select_required`);
}
function _validateDeptGeneral(v, source = "department general requirement") {
  if (v == null) return null;
  if (!Array.isArray(v)) return `${source} list must be an array`;
  for (let i = 0; i < v.length; i++) {
    if (!_isRecord(v[i]) || !_isString(v[i].name) || !_isNullable(v[i].area, _isString))
      return `${source}[${i}] must contain a name and optional area`;
  }
  return null;
}

function _emptyClassIndex() {
  return { terms: [], departments: [], classifications: [], grades: [], gradings: [] };
}
function _validateClassIndex(raw, source = "class index") {
  _assertJson(_isRecord(raw), source, "expected an object");
  _assertJson(Array.isArray(raw.terms), source, "terms must be an array");
  raw.terms.forEach((t, i) => {
    _assertJson(_isRecord(t), source, `terms[${i}] must be an object`);
    _assertJson(_isString(t.year) && _isString(t.term) && _isString(t.label), source,
      `terms[${i}] has invalid identity fields`);
    _assertJson(_isNonNegInt(t.count), source,
      `terms[${i}].count must be a non-negative integer`);
    _assertJson(_safeJsonFile(t.file), source,
      `terms[${i}].file is not a safe JSON filename`);
    _assertJson(t.trend == null || _safeJsonFile(t.trend), source,
      `terms[${i}].trend is not a safe JSON filename`);
    _assertJson(t.status == null || ["past", "current", "upcoming"].includes(t.status), source,
      `terms[${i}].status must be past, current or upcoming`);
  });
  for (const key of ["departments", "classifications", "grades", "gradings"])
    _assertJson(raw[key] == null || _validStringArray(raw[key]), source,
      `${key} must be an array of strings`);
  return {
    terms: raw.terms,
    departments: raw.departments || [],
    classifications: raw.classifications || [],
    grades: raw.grades || [],
    gradings: raw.gradings || [],
  };
}

function _filterValid(raw, validateItem, source, unit) {
  const out = [];
  raw.forEach((item, i) => {
    const error = validateItem(item, `${source}[${i}]`);
    if (error) console.warn(`${error} — ${unit} skipped`);
    else out.push(item);
  });
  return out;
}
function _validateSlot(slot, source = "slot", { requireClassId = true } = {}) {
  if (!_isRecord(slot)) return `${source} must be an object`;
  if (requireClassId ? !_isInteger(slot.class_id) : !_isNullable(slot.class_id, _isInteger))
    return `${source}.class_id must be an integer`;
  if (!_isNullable(slot.day_index, _isInteger)) return `${source}.day_index must be an integer or null`;
  if (!_isNullable(slot.period, _isInteger)) return `${source}.period must be an integer or null`;
  if (!_isNullable(slot.start_time, _isString)) return `${source}.start_time must be a string or null`;
  if (!_isNullable(slot.end_time, _isString)) return `${source}.end_time must be a string or null`;
  return null;
}
function _validateClassRow(row, source = "class row") {
  if (!_isRecord(row)) return `${source} must be an object`;
  for (const key of ["term", "year", "shtm_fg", "deta_shtm_fg", "sbjt_cd", "lt_no",
    "subh_cd", "name", "professor", "department"])
    if (!_isString(row[key])) return `${source}.${key} must be a string`;
  for (const key of ["id", "credits", "applied"])
    if (!_isInteger(row[key])) return `${source}.${key} must be an integer`;
  if (!_validStringArray(row.classification))
    return `${source}.classification must be an array of strings`;
  for (const key of ["enrolled", "quota", "quota_returning", "cart", "cancel_vacancy"])
    if (!_isNullable(row[key], _isInteger)) return `${source}.${key} must be an integer or null`;
  for (const key of ["grade", "college", "language", "status", "room", "grading", "grading_switch"])
    if (!_isNullable(row[key], _isString)) return `${source}.${key} must be a string or null`;
  if (!Array.isArray(row.slots)) return `${source}.slots must be an array`;
  for (let i = 0; i < row.slots.length; i++) {
    const error = _validateSlot(row.slots[i], `${source}.slots[${i}]`);
    if (error) return error;
  }
  return null;
}
function _validateClassRows(raw, source = "class rows") {
  _assertJson(Array.isArray(raw), source, "expected an array");
  return _filterValid(raw, _validateClassRow, source, "row");
}

// Trend payload v2 (scraper/export_json.py): `t` = pass times (epoch seconds),
// `m` = which metrics each pass collected, and per class the points where each
// metric changes — null/absent (all null), an integer (constant), or a flat
// [i0, v0, i1, v1, …] list with i0 = 0 and strictly rising indices.
const TREND_METRICS = ["a", "c", "e", "q"];
function _validChangePoints(enc, n) {
  if (enc == null || _isInteger(enc)) return true;
  if (!Array.isArray(enc) || enc.length < 2 || enc.length % 2 || enc[0] !== 0) return false;
  for (let k = 0; k < enc.length; k += 2) {
    if (!_isInteger(enc[k]) || enc[k] >= n || (k && enc[k] <= enc[k - 2])) return false;
    if (!(enc[k + 1] == null || _isInteger(enc[k + 1]))) return false;
  }
  return true;
}
function _validateTrendData(raw, source = "trend data") {
  _assertJson(_isRecord(raw), source, "expected an object");
  _assertJson(raw.v === 2, source, "unsupported trend format (expected v 2)");
  _assertJson(Array.isArray(raw.t) && raw.t.length > 0, source, "t must be a non-empty array");
  _assertJson(raw.t.every((v, i) => _isInteger(v) && (i === 0 || v > raw.t[i - 1])), source,
    "t must hold rising epoch seconds");
  const n = raw.t.length;
  _assertJson(_isRecord(raw.m), source, "m must be an object");
  for (const [k, enc] of Object.entries(raw.m))
    _assertJson(TREND_METRICS.includes(k) && _validChangePoints(enc, n), source, `m.${k} is malformed`);
  _assertJson(_isRecord(raw.series), source, "series must be an object");
  for (const [key, series] of Object.entries(raw.series)) {
    _assertJson(_isRecord(series), source, `series.${key} must be an object`);
    for (const metric of TREND_METRICS)
      _assertJson(_validChangePoints(series[metric], n), source,
        `series.${key}.${metric} is malformed`);
  }
  _assertJson(raw.tz == null || _isString(raw.tz), source, "tz must be a string");
  _assertJson(raw.updated == null || _isString(raw.updated), source, "updated must be a string");
  _assertJson(_isNullable(raw.closed, _isBool), source, "closed must be boolean");
  _assertJson(raw.closedAt == null || _isString(raw.closedAt), source, "closedAt must be a string");
  return raw;
}
function _cpDecode(enc, n) {
  if (enc == null || _isInteger(enc)) return new Array(n).fill(enc ?? null);
  const out = new Array(n);
  for (let k = 0; k < enc.length; k += 2) {
    const end = k + 2 < enc.length ? enc[k + 2] : n;
    out.fill(enc[k + 1], enc[k], end);
  }
  return out;
}
// Dense {a, c, e, q} arrays for one class of a validated v2 payload, or null.
// A value is nulled where its pass did not collect that metric (quota always is).
function trendSeriesOf(data, key) {
  const enc = data.series[key];
  if (!enc) return null;
  const memo = data._decoded || (data._decoded = new Map());
  if (memo.has(key)) return memo.get(key);
  const n = data.t.length;
  if (!data._mask) data._mask = Object.fromEntries(
    ["a", "c", "e"].map((k) => [k, _cpDecode(data.m[k] ?? 0, n)]));
  const out = { q: _cpDecode(enc.q, n) };
  for (const k of ["a", "c", "e"]) {
    const values = _cpDecode(enc[k], n), mask = data._mask[k];
    out[k] = values.map((v, i) => (mask[i] ? v : null));
  }
  if (memo.size >= 64) memo.delete(memo.keys().next().value);   // bounded memo
  memo.set(key, out);
  return out;
}

function _emptyExploreData() {
  return { names: [], profs: [], depts: [], terms: [], codes: [],
    byCode: new Map(), profById: new Map() };
}
function _validateExploreData(raw, source = "explore index") {
  _assertJson(_isRecord(raw), source, "expected an object");
  _assertJson(_isInteger(raw.version), source, "version must be an integer");
  _assertJson(_isString(raw.generated), source, "generated must be a string");
  _assertJson(_isRecord(raw.strings), source, "strings must be an object");
  const strings = raw.strings;
  _assertJson(_validStringArray(strings.names), source, "strings.names must be an array of strings");
  _assertJson(_validStringArray(strings.depts), source, "strings.depts must be an array of strings");
  _assertJson(Array.isArray(strings.profs), source, "strings.profs must be an array");
  strings.profs.forEach((p, i) => {
    _assertJson(_isRecord(p) && _isString(p.id) && _isString(p.name), source,
      `strings.profs[${i}] has invalid identity fields`);
    _assertJson(Array.isArray(p.depts) && p.depts.every((d) => _isInteger(d)
      && d >= 0 && d < strings.depts.length), source,
      `strings.profs[${i}].depts must contain valid department indexes`);
  });
  _assertJson(Array.isArray(raw.terms), source, "terms must be an array");
  raw.terms.forEach((t, i) => _assertJson(Array.isArray(t) && t.length === 2
    && _isString(t[0]) && _isString(t[1]), source, `terms[${i}] must be [year, term]`));
  _assertJson(Array.isArray(raw.codes), source, "codes must be an array");
  raw.codes.forEach((c, i) => {
    _assertJson(_isRecord(c) && _isString(c.c) && Array.isArray(c.names) && c.names.length > 0,
      source, `codes[${i}] has invalid identity fields`);
    _assertJson(c.names.every((n) => _isInteger(n) && n >= 0 && n < strings.names.length), source,
      `codes[${i}].names contains an invalid name index`);
    for (const direction of ["prev", "next"]) {
      if (c[direction] == null) continue;
      _assertJson(Array.isArray(c[direction]), source, `codes[${i}].${direction} must be an array`);
      c[direction].forEach((link, j) => _assertJson(_isRecord(link) && _isString(link.c)
        && (link.conf == null || _isString(link.conf)), source,
        `codes[${i}].${direction}[${j}] has invalid fields`));
    }
    _assertJson(Array.isArray(c.o) && c.o.length > 0, source, `codes[${i}].o must be a non-empty array`);
    c.o.forEach((o, j) => {
      _assertJson(Array.isArray(o) && o.length >= 6, source, `codes[${i}].o[${j}] has too few fields`);
      _assertJson(_isInteger(o[0]) && o[0] >= 0 && o[0] < raw.terms.length, source,
        `codes[${i}].o[${j}] has an invalid term index`);
      _assertJson(_isInteger(o[1]) && o[1] >= 0 && o[1] < strings.names.length, source,
        `codes[${i}].o[${j}] has an invalid name index`);
      const profs = Array.isArray(o[2]) ? o[2] : [o[2]];
      _assertJson(profs.every((p) => _isInteger(p) && p >= 0 && p < strings.profs.length), source,
        `codes[${i}].o[${j}] has an invalid professor index`);
      _assertJson(_isInteger(o[3]) && o[3] >= 0 && o[3] < strings.depts.length, source,
        `codes[${i}].o[${j}] has an invalid department index`);
      _assertJson(_isInteger(o[4]), source, `codes[${i}].o[${j}].credits must be an integer`);
      _assertJson(_isString(o[5]), source, `codes[${i}].o[${j}].lt_no must be a string`);
    });
  });
  return raw;
}

function _validateStoredEntry(c, source = "stored entry") {
  if (!_isRecord(c)) return `${source} must be an object`;
  for (const key of ["manual", "removed", "timeChanged"])
    if (!_isNullable(c[key], _isBool)) return `${source}.${key} must be boolean`;
  for (const key of ["year", "term", "sbjt_cd", "lt_no"])
    if (!_isString(c[key])) return `${source}.${key} must be a string`;
  if (c.manual === true && !_isString(c.name))
    return `${source}.name must be a string for manual entries`;
  for (const key of ["name", "professor"])
    if (!_isNullable(c[key], _isString)) return `${source}.${key} must be a string or null`;
  if (!_isNullable(c.credits, _isInteger)) return `${source}.credits must be an integer or null`;
  if (c.slots != null) {
    if (!Array.isArray(c.slots)) return `${source}.slots must be an array`;
    for (let i = 0; i < c.slots.length; i++) {
      const error = _validateSlot(c.slots[i], `${source}.slots[${i}]`, { requireClassId: false });
      if (error) return error;
    }
  }
  return null;
}
function _validateStoredEntries(raw, source = "stored entries") {
  return Array.isArray(raw) ? _filterValid(raw, _validateStoredEntry, source, "entry") : [];
}
function _validateSheetMeta(raw) {
  if (!_isRecord(raw) || !Array.isArray(raw.ids) || !raw.ids.every(_isInteger)) return null;
  const objectKeys = ["names", "counts", "seen", "sems"];
  if (!objectKeys.every((key) => raw[key] == null || _isRecord(raw[key]))) return null;
  if (raw.active != null && !_isInteger(raw.active)) return null;
  if (raw.nextId != null && !_isInteger(raw.nextId)) return null;
  if (raw.names && !Object.values(raw.names).every(_isString)) return null;
  if (raw.counts && !Object.values(raw.counts).every(_isNonNegInt)) return null;
  if (raw.sems && !Object.values(raw.sems).every((v) => _isNullable(v, _isString))) return null;
  if (raw.seen && !Object.values(raw.seen).every(_isString)) return null;
  if (raw.cur != null && !_isString(raw.cur)) return null;
  return raw;
}
function _validateImportEntries(raw, label) {
  _assertJson(Array.isArray(raw), label, "expected an array");
  raw.forEach((entry, i) => {
    const error = _validateStoredEntry(entry, `${label}[${i}]`);
    if (error) throw _jsonError(label, error);
  });
  return raw;
}

function _validateGradIndex(raw, source = "graduation index") {
  _assertJson(Array.isArray(raw), source, "expected an array");
  return raw.filter((entry, i) => {
    const valid = _isRecord(entry) && _isString(entry.id) && _isString(entry.major)
      && _isString(entry.batch) && _safeJsonFile(entry.file);
    if (!valid) console.warn(`${source}[${i}] is invalid — entry skipped`);
    return valid;
  });
}
function _validateGradSpec(raw, source = "graduation spec") {
  _assertJson(_isRecord(raw), source, "expected an object");
  for (const key of ["id", "major"])
    _assertJson(_isString(raw[key]), source, `${key} must be a string`);
  _assertJson(_isString(raw.batch) || _validStringArray(raw.batch), source,
    "batch must be a string or an array of strings");
  for (const key of ["college", "source"])
    _assertJson(raw[key] == null || _isString(raw[key]), source, `${key} must be a string`);
  for (const key of ["total_credits", "major_min_credits", "major_double_credits", "minor_credits", "english_min_courses"])
    _assertJson(raw[key] == null || _isFiniteNumber(raw[key]), source, `${key} must be a number`);
  _assertJson(raw.general == null || (_isString(raw.general) && _safeJsonFile(`${raw.general}.json`)), source,
    "general must be a safe JSON file stem");
  _assertJson(raw.notes == null || _validStringArray(raw.notes), source, "notes must be an array of strings");
  for (const [key, validator] of [
    ["major_required_known", _validateCourseRules],
    ["dept_required_general", _validateDeptGeneral],
    ["major_required_match", _validateMatchRule],
    ["major_select_match", _validateMatchRule],
    ["external_recognition", _validateExternalRecognition],
    ["suri", _validateSuri],
  ]) {
    const error = validator(raw[key], `${source}.${key}`);
    _assertJson(!error, source, error || `${key} has an invalid type`);
  }
  _assertJson(raw.track == null || _isRecord(raw.track) || _isString(raw.track), source,
    "track has an invalid type");
  _assertJson(raw.grad_course_policy == null || _isRecord(raw.grad_course_policy), source,
    "grad_course_policy must be an object");
  if (raw.tracks != null) {
    _assertJson(Array.isArray(raw.tracks), source, "tracks must be an array");
    raw.tracks.forEach((track, i) => {
      const error = _validateTrack(track, `${source}.tracks[${i}]`);
      _assertJson(!error, source, error || "track has an invalid type");
    });
  }
  return raw;
}
function _emptyAreaCodes() {
  return { codes: {}, exceptions: {}, flex_recognition: {}, gwonjang: [], junggeup: [] };
}
function _validateAreaCodes(raw, source = "general-education area codes") {
  _assertJson(_isRecord(raw), source, "expected an object");
  for (const key of ["codes", "exceptions", "legacy_world", "area_labels", "legacy_labels", "modern_labels"]) {
    _assertJson(raw[key] == null || _isRecord(raw[key]), source, `${key} must be an object`);
    if (raw[key]) for (const [name, value] of Object.entries(raw[key]))
      _assertJson(_isString(value), source, `${key}.${name} must be a string`);
  }
  _assertJson(raw.english_tiers == null || _isRecord(raw.english_tiers), source,
    "english_tiers must be an object");
  if (raw.english_tiers) for (const [name, value] of Object.entries(raw.english_tiers))
    _assertJson(_validStringArray(value), source, `english_tiers.${name} must be a string array`);
  _assertJson(raw.flex_recognition == null || _isRecord(raw.flex_recognition), source,
    "flex_recognition must be an object");
  if (raw.flex_recognition) for (const [name, value] of Object.entries(raw.flex_recognition))
    _assertJson(name.startsWith("_") ? _isString(value) : _validStringArray(value), source,
      `flex_recognition.${name} must be a string array`);
  for (const key of ["gwonjang_codes", "junggeup_codes"])
    _assertJson(raw[key] == null || _validStringArray(raw[key]), source, `${key} must be an array of strings`);
  for (const key of ["note", "legacy_world_note", "gwonjang_note", "junggeup_note"])
    _assertJson(raw[key] == null || _isString(raw[key]), source, `${key} must be a string`);
  return {
    codes: raw.codes || {},
    exceptions: raw.exceptions || {},
    legacy_world: raw.legacy_world || {},
    area_labels: raw.area_labels || {},
    legacy_labels: raw.legacy_labels || {},
    modern_labels: raw.modern_labels || {},
    english_tiers: raw.english_tiers || {},
    flex_recognition: raw.flex_recognition || {},
    gwonjang: raw.gwonjang_codes || [],
    junggeup: raw.junggeup_codes || [],
  };
}
function _validateCodeEquiv(raw, source = "course-code equivalence") {
  _assertJson(_isRecord(raw), source, "expected an object");
  _assertJson(raw.canon == null || _isRecord(raw.canon), source, "canon must be an object");
  if (raw.canon) for (const [key, value] of Object.entries(raw.canon))
    _assertJson(_isString(key) && _isString(value), source, "canon entries must map strings to strings");
  return raw.canon || {};
}
function _validateGyo(raw, source = "general-education rules") {
  _assertJson(_isRecord(raw), source, "expected an object");
  _assertJson(_isString(raw.id), source, "id must be a string");
  _assertJson(_isNullable(raw.total_min, _isFiniteNumber), source, "total_min must be a number or null");
  _assertJson(Array.isArray(raw.buckets), source, "buckets must be an array");
  raw.buckets.forEach((b, i) => {
    _assertJson(_isRecord(b) && _isString(b.key) && _isString(b.name) && _isFiniteNumber(b.min), source,
      `buckets[${i}] has invalid identity or minimum`);
    _assertJson(b.areas == null || _validStringArray(b.areas), source,
      `buckets[${i}].areas must be an array of strings`);
    _assertJson(_isNullable(b.pick_min_areas, _isNonNegInt), source,
      `buckets[${i}].pick_min_areas must be a non-negative integer`);
    if (b.area_min != null) {
      _assertJson(Array.isArray(b.area_min), source, `buckets[${i}].area_min must be an array`);
      b.area_min.forEach((a, j) => {
        _assertJson(_isRecord(a) && _validStringArray(a.areas) && _isFiniteNumber(a.min), source,
          `buckets[${i}].area_min[${j}] has invalid fields`);
        _assertJson(_isNullable(a.label, _isString), source,
          `buckets[${i}].area_min[${j}].label must be a string`);
        _assertJson(_isNullable(a.ref, _isBool), source,
          `buckets[${i}].area_min[${j}].ref must be boolean`);
      });
    }
  });
  _assertJson(raw.college == null || _isString(raw.college), source, "college must be a string");
  _assertJson(raw.notes == null || _validStringArray(raw.notes), source, "notes must be an array of strings");
  if (raw.required_one_of != null) {
    _assertJson(Array.isArray(raw.required_one_of), source, "required_one_of must be an array");
    raw.required_one_of.forEach((r, i) => {
      _assertJson(_isRecord(r) && _isString(r.list) && _isNonNegInt(r.min_courses)
        && _isString(r.label), source,
        `required_one_of[${i}] has invalid fields`);
      _assertJson(r.note == null || _isString(r.note), source,
        `required_one_of[${i}].note must be a string`);
    });
  }
  for (const key of ["applies", "note", "era"])
    _assertJson(raw[key] == null || _isString(raw[key]), source, `${key} must be a string`);
  _assertJson(raw.writing_req == null || _isRecord(raw.writing_req), source, "writing_req must be an object");
  _assertJson(raw.foreign_req == null || _isRecord(raw.foreign_req), source, "foreign_req must be an object");
  _assertJson(raw.total_min_diagnostic == null || _isFiniteNumber(raw.total_min_diagnostic), source,
    "total_min_diagnostic must be a number");
  return raw;
}
function _validateStatus(raw, source = "status response") {
  _assertJson(_isRecord(raw), source, "expected an object");
  if (raw.counts != null) {
    _assertJson(_isRecord(raw.counts), source, "counts must be an object");
    for (const key of ["classes", "slots", "terms"])
      _assertJson(raw.counts[key] == null || _isFiniteNumber(raw.counts[key]), source, `counts.${key} must be numeric`);
  }
  for (const key of ["refresh", "counts_refresh"])
    _assertJson(raw[key] == null || _isRecord(raw[key]), source, `${key} must be an object`);
  return raw;
}
function _validateTimeStats(raw, source = "time statistics") {
  _assertJson(Array.isArray(raw), source, "expected an array");
  raw.forEach((s, i) => {
    _assertJson(_isRecord(s) && _isString(s.year) && _isString(s.term)
      && _isFiniteNumber(s.total) && _isFiniteNumber(s.timed), source,
      `${source}[${i}] has invalid fields`);
  });
  return raw;
}

// ---------- static data layer ----------
// Catalog comes from prebuilt JSON in /data/classes (index.json + one file per term), so
// the page needs no backend. The same files are served by the Python server too,
// so search/vocab work identically with or without it.
let _dataIndex = null;
let _dataIndexPending = null;
const _termData = new Map();   // "year|term" -> [class rows]
const _termPending = new Map();
// A failed load is not an empty catalog: nothing is cached, the failure is
// remembered (_indexFailed / _failedTerms) and the next call retries.
let _indexFailed = false;
const _failedTerms = new Set();   // "year|term" whose class file did not load
async function dataIndex() {
  if (_dataIndex) return _dataIndex;
  if (_dataIndexPending) return _dataIndexPending;
  _dataIndexPending = (async () => {
    try {
      _dataIndex = await _fetchJson("data/classes/index.json", _validateClassIndex,
        { label: "class index" });
      _indexFailed = false;
      return _dataIndex;
    } catch (e) {
      console.error(`class index rejected: ${e.message}`);
      _indexFailed = true;
      return _emptyClassIndex();
    } finally {
      _dataIndexPending = null;
    }
  })();
  return _dataIndexPending;
}
// did any class file the given (year|term) keys need fail to load?
function catalogUnavailable(semKeys) {
  return _indexFailed || semKeys.some((k) => _failedTerms.has(k));
}
async function termRows(year, term) {
  const key = `${year}|${term}`;
  if (_termData.has(key)) return _termData.get(key);
  if (_termPending.has(key)) return _termPending.get(key);
  const p = (async () => {
    try {
      const meta = (await dataIndex()).terms.find((t) => t.year === year && t.term === term);
      let rows = [];
      if (meta) {
        try {
          rows = await _fetchJson("data/classes/" + meta.file, _validateClassRows,
            { label: `term ${meta.file}`, source: `term ${meta.file}` });
          _failedTerms.delete(key);
        } catch (e) {
          console.warn(`${e.message} — skipped`);
          _failedTerms.add(key);
          return [];                // not cached: the next search retries this term
        }
      }
      _termData.set(key, rows);
      return rows;
    } finally {
      _termPending.delete(key);
    }
  })();
  _termPending.set(key, p);
  return p;
}
// does the query narrow results by anything other than year/term?
function hasOtherFilters(f) {
  return !!(f.name || f.department || f.room || f.credits || f.days?.length || f.timeSlots?.length
    || f.classifications?.length || f.levels?.length || f.grades?.length
    || f.gradings?.length || f.switchableOnly || f.seatsOnly || f.cancelOnly
    || f.englishOnly || f.emptyOnly || f.timedOnly);
}
// which term files to load. Year/term scope them; otherwise every matching term
// is searched so "all years" is complete. Only a TRULY empty query (no filters at
// all) falls back to the latest term, to avoid loading the whole catalog for nothing.
async function rowsForScope(f) {
  const idx = await dataIndex();
  let ts = idx.terms.filter((t) => (!f.year || t.year === f.year) && (!f.term || t.term === f.term));
  if (!f.year && !f.term && !hasOtherFilters(f)) ts = idx.terms.slice(0, 1);
  // fetched in parallel (termRows isolates each term's failure), kept in order
  return (await Promise.all(ts.map((t) => termRows(t.year, t.term)))).flat();
}
// subsequence: query chars appear in order in the haystack
function subseqMatch(hay, needle) {
  hay = (hay || "").toLowerCase(); needle = needle.toLowerCase();
  if (!needle) return true;
  let i = 0;
  for (const ch of hay) if (ch === needle[i] && ++i === needle.length) return true;
  return false;
}
// first char of each whitespace word: "심층신경망의 수학적 기초" -> "심수기"
function wordInitials(name) {
  return (name || "").toLowerCase().split(/\s+/).filter(Boolean).map((w) => w[0]).join("");
}
// relevance of a name vs a (possibly shorthand) query. 0 = no match; higher = better.
// Lets a shorthand like "심수기" rank the intended class above loose subsequence noise.
function nameScore(name, q) {
  const n = (name || "").toLowerCase(); q = (q || "").toLowerCase();
  if (!q) return 1;
  if (n.includes(q)) return n.startsWith(q) ? 6 : 5;     // substring (prefix best)
  const ini = wordInitials(name);
  if (ini === q) return 4;                                // exact word-initials
  if (ini.startsWith(q)) return 3;
  if (subseqMatch(ini, q)) return 2;                      // initials subsequence (skips prefixes)
  if (subseqMatch(n, q)) return 1;                        // loose full-name subsequence
  return 0;
}
// "326.513 001", "326.513-001", "326.513(001)" -> { code, lt }; anything else -> null
const _codeSectionCache = new Map();
function codeSection(q) {
  if (!_codeSectionCache.has(q)) {
    const m = /^\s*([a-z0-9]+\.[a-z0-9]+)\s*[-(\s]\s*(\d{1,3})\s*\)?\s*$/i.exec(q || "");
    _codeSectionCache.set(q, m ? { code: m[1].toLowerCase(), lt: m[2].padStart(3, "0") } : null);
  }
  return _codeSectionCache.get(q);
}
function matchRow(c, f) {
  const has = (hay, needle) => (hay || "").toLowerCase().includes(needle.toLowerCase());
  const cs = f.name ? codeSection(f.name) : null;
  if (cs) {
    if ((c.sbjt_cd || "").toLowerCase() !== cs.code || c.lt_no !== cs.lt) return false;
  } else if (f.name && nameScore(c.name, f.name) === 0 && !has(c.professor, f.name)
      && !has(c.sbjt_cd, f.name)) return false;
  if (f.department && !has(c.department, f.department)) return false;
  if (f.grades?.length && !f.grades.includes(gradeBucket(c.grade))) return false;
  const cls = c.classification || [];
  if (f.classifications?.length && !f.classifications.some((x) => cls.includes(x))) return false;
  if (f.levels?.length) {
    const ok = f.levels.some((lv) =>
      lv === "대학원" ? GRAD_LEVELS.some((g) => cls.includes(g)) : cls.includes(lv));
    if (!ok) return false;
  }
  if (f.credits != null) {
    const cr = Number(c.credits);
    if (f.credits === "4+" ? !(cr >= 4) : cr !== f.credits) return false;
  }
  if (f.room && !has(c.room, f.room)) return false;
  if (f.englishOnly && c.language !== "영어") return false;
  // 평가방식 미수집(옛 데이터, c.grading 없음) 강좌는 평가방식 필터에서 제외된다
  if (f.gradings?.length && !f.gradings.includes(c.grading)) return false;
  if (f.switchableOnly && c.grading_switch !== "Y") return false;
  // 여석 = 정원 − 신청; 인원 미수집(null) 강좌는 여석 필터에서 제외된다
  if (f.seatsOnly && !(c.quota != null && c.applied != null && c.quota - c.applied > 0)) return false;
  // 취소여석 배지(지정 시간대 신청 대상); 미수집(null)은 필터에서 제외된다
  if (f.cancelOnly && c.cancel_vacancy !== 1) return false;
  if (f.days?.length) {
    if (!(c.slots || []).some((s) => s.day_index != null && f.days.includes(s.day_index)))
      return false;
  }
  if (f.timeSlots?.length) {
    const ms = timedMeetings(c);
    if (!ms.length) return false;
    if (f.timeMode === "fit") {
      if (!ms.every((m) => f.timeSlots.some((iv) => iv.day === m.day && iv.a <= m.a && m.b <= iv.b)))
        return false;
    } else {
      if (!ms.some((m) => f.timeSlots.some((iv) => iv.day === m.day && m.a < iv.b && iv.a < m.b)))
        return false;
    }
  }
  return true;
}
// busy meeting intervals from the current timetable (skip removed; keep key to
// exclude a class from clashing with itself)
// Timed meetings of a class: {s, day, a, b}, a/b in minutes since midnight.
function timedMeetings(c) {
  const out = [];
  for (const s of c?.slots || []) {
    if (s.day_index == null || !s.start_time || !s.end_time) continue;
    out.push({ s, day: s.day_index, a: toMin(s.start_time), b: toMin(s.end_time) });
  }
  return out;
}
function timetableBusy() {
  return timetable.filter((c) => !c.removed)
    .flatMap((c) => timedMeetings(c).map(({ day, a, b }) => ({ key: classKey(c), day, a, b })));
}
function overlapsBusy(c, busy) {
  const key = classKey(c);
  return timedMeetings(c).some(({ day, a, b }) =>
    busy.some((x) => x.key !== key && x.day === day && a < x.b && x.a < b));
}
// Same order as String#localeCompare with the default locale, without
// re-resolving the locale on every comparison of a multi-thousand-row sort.
const _collate = new Intl.Collator().compare;
// The filtered + sorted result of the last query. "더 보기" pages through the
// SAME filters object, so it slices this instead of re-filtering and
// re-sorting the whole scope for every 100 rows.
let _searchCache = null;
async function searchLocal(f, { limit = 100, offset = 0 } = {}) {
  const busyKey = f.emptyOnly ? JSON.stringify(timetableBusy()) : "";
  let rows;
  if (_searchCache && _searchCache.f === f && _searchCache.busyKey === busyKey) {
    rows = _searchCache.rows;
  } else {
    rows = await _searchRows(f);
    _searchCache = { f, busyKey, rows };
  }
  return { total: rows.length, classes: limit == null ? rows : rows.slice(offset, offset + limit) };
}
async function _searchRows(f) {
  let rows = (await rowsForScope(f)).filter((c) => matchRow(c, f));
  if (f.emptyOnly) {   // only classes that fit the timetable's free slots (no overlap)
    const busy = timetableBusy();
    rows = rows.filter((c) => !overlapsBusy(c, busy));
  }
  if (f.timedOnly) {   // only classes with a scheduled time (exclude 시간미정/TBA)
    rows = rows.filter((c) => (c.slots || []).some((s) => s.day_index != null && s.start_time));
  }
  if (f.name) {   // rank by name relevance so a shorthand surfaces the best match first
    const score = new Map(rows.map((c) => [c, nameScore(c.name, f.name)]));
    // same relevance: one subject's sections stay together, in section order
    rows.sort((a, b) => score.get(b) - score.get(a)
      || _collate(a.name || "", b.name || "")
      || _collate(a.sbjt_cd || "", b.sbjt_cd || "")
      || _collate(a.lt_no || "", b.lt_no || ""));
  } else {
    rows.sort((a, b) => _collate(a.name || "", b.name || "")
      || _collate(a.lt_no || "", b.lt_no || ""));
  }
  return rows;
}
async function lookupLocal(keys) {
  const want = new Set(keys.map((k) => k.join("|")));
  const terms = new Map(keys.map(([y, t]) => [`${y}|${t}`, [y, t]]));
  const out = [];
  for (const [, [y, t]] of terms)
    for (const c of await termRows(y, t))
      if (want.has([c.year, c.term, c.sbjt_cd, c.lt_no].join("|"))) out.push(c);
  return out;
}

// ---------- export (client-side: no backend) ----------
const EXPORT_HEADERS = ["연도", "학기", "교과목명", "교수", "단과대학", "학과", "교과목번호",
  "강좌번호", "학점", "학년", "이수구분", "정원", "재학생정원", "신입생정원", "신청",
  "평가방식", "평가방식전환가능", "수업시간"];
function fmtSlotsExport(slots) {
  return (slots || []).filter((s) => s.day_index != null && s.start_time)
    .map((s) => `${DAYS[s.day_index]}(${s.start_time}~${s.end_time || ""})`).join("/");
}
function exportRow(c) {
  const q = c.quota, ret = c.quota_returning;
  return [c.year || "", shortTermLabel(c.term),
    c.name || "", c.professor || "", c.college || "", c.department || "",
    c.sbjt_cd || "", c.lt_no || "", c.credits ?? "", c.grade || "",
    (c.classification || []).join(" "), q ?? "", ret ?? "",
    (q != null && ret != null) ? q - ret : "", c.applied ?? "",
    c.grading || "", c.grading_switch || "", fmtSlotsExport(c.slots)];
}
function _sanitizeSpreadsheetCell(v) {
  if (typeof v !== "string") return v;
  return (/^[\t\r ]*[=+\-@]|^[\t\r]/.test(v)) ? "'" + v : v;
}
function rowsToCsv(classes) {
  const esc = (v) => {
    v = String(_sanitizeSpreadsheetCell(v) ?? "");
    return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  return [EXPORT_HEADERS.join(","), ...classes.map((c) => exportRow(c).map(esc).join(","))].join("\r\n");
}
const SHEETJS_URL = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
const SHEETJS_SRI = "sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT";
let _xlsxLib;
function loadSheetJS() {
  if (!_xlsxLib) {
    _xlsxLib = _loadScript(
      SHEETJS_URL,
      () => window.XLSX,
      "XLSX 라이브러리 로드 실패 (네트워크 확인)",
      { integrity: SHEETJS_SRI, crossOrigin: "anonymous", referrerPolicy: "no-referrer" },
    ).catch((e) => { _xlsxLib = null; throw e; });
  }
  return _xlsxLib;
}
async function rowsToXlsx(classes) {
  let XLSX;
  try { XLSX = await loadSheetJS(); }
  catch (e) { notify(`${e.message} — CSV로 내보내세요.`); return; }
  const rows = classes.map((c) => exportRow(c).map(_sanitizeSpreadsheetCell));
  const ws = XLSX.utils.aoa_to_sheet([EXPORT_HEADERS, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "classes");
  const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  downloadBlob(new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }), "classes.xlsx");
}
function classKey(c) { return `${c.year}|${c.term}|${c.sbjt_cd}|${c.lt_no}`; }
function semKey(c) { return `${c.year}|${c.term}`; }
// chronological order within a year: 1학기 < 여름 < 2학기 < 겨울
const TERM_ORDER = [
  "U000200001U000300001", // 1학기 Spring
  "U000200001U000300002", // 여름학기 Summer
  "U000200002U000300001", // 2학기 Fall
  "U000200002U000300002", // 겨울학기 Winter
];
function termRank(t) { const i = TERM_ORDER.indexOf(t); return i < 0 ? 0 : i; }
function semRankKey(key) { const [y, t] = String(key).split("|"); return Number(y) * 10 + termRank(t); }
// newest semester present in the catalog (index.json terms), as a "year|term" key
function catalogNewest() {
  const terms = _dataIndex?.terms || [];
  let best = "", bestR = -Infinity;
  for (const t of terms) {
    const k = `${t.year}|${t.term}`, r = semRankKey(k);
    if (r > bestR) { bestR = r; best = k; }
  }
  return best;
}
// config.js: the page semester to open on first load (before any saved choice).
// Authoritative — honored even if absent from the catalog. "" when not configured.
function configuredSemester() {
  const y = (window.DEFAULT_SEMESTER_YEAR || "").toString().trim();
  const t = resolveTermDefault(window.DEFAULT_SEMESTER_TERM);
  return (y && t) ? `${y}|${t}` : "";
}
// the default semester for fresh state: configured value wins, else newest catalog term
function defaultSemester() { return configuredSemester() || catalogNewest(); }
// every selectable semester: catalog terms ∪ semesters any sheet belongs to, newest first
function availableSemesters() {
  const set = new Set();
  for (const t of (_dataIndex?.terms || [])) set.add(`${t.year}|${t.term}`);
  for (const k of Object.values(meta.sems)) if (k) set.add(k);
  if (meta.cur) set.add(meta.cur);
  return [...set].sort((a, b) => semRankKey(b) - semRankKey(a));
}
function semLabel(key) {
  const [y, t] = String(key).split("|");
  const hit = (_dataIndex?.terms || []).find((x) => x.year === y && x.term === t);
  if (hit && hit.label) return hit.label;                 // "2026 2학기"
  return `${y} ${shortTermLabel(t)}`;
}
// backfill sems for pre-feature sheets + pick a default cur (runs after catalog loads)
function migrateSemesters() {
  if (!_dataIndex) return;
  const def = defaultSemester();
  for (const id of meta.ids) if (!meta.sems[id]) meta.sems[id] = def;
  if (!meta.cur) {
    const a = activeId();
    meta.cur = (a != null && meta.sems[a]) || def;
  }
  _isolateSemester();
  _saveMeta();
}
// Sheets are per semester: the open sheet always belongs to meta.cur, or none is open.
// Returns true when the open sheet changed.
function _isolateSemester() {
  const a = activeId();
  if (a != null && meta.sems[a] === meta.cur) return false;
  const idx = meta.ids.findIndex((id) => meta.sems[id] === meta.cur);
  if (idx === meta.active) return false;
  meta.active = idx;                              // -1 when this semester has no sheet
  timetable = idx >= 0 ? _loadSheet(activeId()) : [];
  return true;
}
// semesters other than the current one that have sheets: [[key, count]], newest first
function _otherSemesterSheets() {
  const n = new Map();
  for (const id of meta.ids) {
    const k = meta.sems[id];
    if (k && k !== meta.cur) n.set(k, (n.get(k) || 0) + 1);
  }
  return [...n].sort((a, b) => semRankKey(b[0]) - semRankKey(a[0]));
}
function colorIndexFor(c) {
  let h = 0; const k = classKey(c);
  for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) >>> 0;
  return h % PALETTE.length;
}
function colorFor(c) { return PALETTE[colorIndexFor(c)]; }
function periodLabel(p) { return String(8 + p).padStart(2, "0"); }
function hhmm(min) {
  return `${String((min / 60) | 0).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

// ---------- time-slot grid filter (interactive modal) ----------
const TG_START = 8 * 60;          // 08:00
const TG_END = 22 * 60;           // 22:00
const TG_STEP = 30;               // 30-min cells
const TG_ROWS = (TG_END - TG_START) / TG_STEP;
let _timeCells = new Set();       // committed keys: "day:startMin"
let _timeMode = "overlap";        // "overlap" (겹치는 강좌) | "fit" (안에 들어가는 강좌)
let _timeModalOpen = false;
let _tgDragCleanup = null;

function selectedTimeIntervals(cells = _timeCells) {
  const byDay = new Map();
  for (const key of cells) {
    const [dStr, mStr] = key.split(":");
    const d = Number(dStr), m = Number(mStr);
    if (!Number.isInteger(d) || !Number.isInteger(m)) continue;
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(m);
  }
  const out = [];
  for (const d of [...byDay.keys()].sort((a, b) => a - b)) {
    const mins = byDay.get(d).sort((a, b) => a - b);
    let a = mins[0], b = a + TG_STEP;
    for (let i = 1; i < mins.length; i++) {
      if (mins[i] <= b) b = Math.max(b, mins[i] + TG_STEP);
      else { out.push({ day: d, a, b }); a = mins[i]; b = a + TG_STEP; }
    }
    out.push({ day: d, a, b });
  }
  return out;
}
function formatTimeIntervals(intervals, max = 2) {
  if (!intervals.length) return "";
  const head = intervals.slice(0, max).map((iv) => `${DAYS[iv.day]} ${hhmm(iv.a)}~${hhmm(iv.b)}`).join(", ");
  return intervals.length > max ? `${head} 외 ${intervals.length - max}` : head;
}
function setTimeSelectionFromIntervals(intervals, mode = "overlap") {
  _timeCells = new Set();
  for (const iv of intervals || []) {
    if (!Number.isInteger(iv.day) || iv.day < 0 || iv.day >= DAYS.length) continue;
    const start = Math.max(TG_START, Math.floor(iv.a / TG_STEP) * TG_STEP);
    const end = Math.min(TG_END, Math.ceil(iv.b / TG_STEP) * TG_STEP);
    for (let m = start; m < end; m += TG_STEP) _timeCells.add(`${iv.day}:${m}`);
  }
  _timeMode = mode === "fit" ? "fit" : "overlap";
  updateTimeFilterButton();
}
function updateTimeFilterButton() {
  const btn = $("#timeFilterBtn"), clr = $("#timeFilterClear");
  if (!btn) return;
  const ivs = selectedTimeIntervals();
  if (!ivs.length) {
    btn.textContent = "시간 설정";
    btn.classList.remove("on");
    btn.title = "시간표 그리드에서 원하는 시간대를 선택합니다";
    if (clr) clr.hidden = true;
  } else {
    const label = formatTimeIntervals(ivs, 1);
    btn.textContent = label;
    btn.classList.add("on");
    btn.title = `${_timeMode === "fit" ? "선택 시간 내 강좌" : "선택 시간 포함 강좌"}: ${formatTimeIntervals(ivs, 6)}`;
    if (clr) clr.hidden = false;
  }
}
function closeTimeModal() {
  if (!_timeModalOpen) return;
  _timeModalOpen = false;
  if (_tgDragCleanup) { _tgDragCleanup(); _tgDragCleanup = null; }
  $("#timeModal").close();
  $("#timeModal").classList.add("hidden");
  $("#timeFilterBtn")?.focus();
}
function openTimeModal() {
  const modal = $("#timeModal");
  if (!modal || modal.open) return;
  _timeModalOpen = true;
  const draft = new Set(_timeCells);
  let draftMode = _timeMode;
  const busy = timetableBusy();
  const isBusy = (d, m) => busy.some((x) => x.day === d && m < x.b && x.a < m + TG_STEP);

  const cellMap = new Map();
  const summaryEl = el("span", { className: "tg-summary", id: "tgSummary", role: "status" });
  const modeHint = el("span", { className: "tg-mode-hint" });
  const modeButtons = new Map();

  const refreshSummary = () => {
    const ivs = selectedTimeIntervals(draft);
    summaryEl.textContent = ivs.length
      ? `${draft.size}칸 · ${formatTimeIntervals(ivs, 3)}`
      : "선택한 시간 없음";
  };
  const syncModeUI = () => {
    for (const [m, b] of modeButtons) {
      const on = m === draftMode;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    modeHint.textContent = draftMode === "fit"
      ? "모든 수업이 선택한 시간 안에 있는 강좌를 찾습니다."
      : "수업이 한 번이라도 선택한 시간과 겹치는 강좌를 찾습니다.";
  };
  const syncCells = () => {
    for (const [k, node] of cellMap) {
      if (draft.has(k) === node.classList.contains("on")) continue;
      node.classList.toggle("on", draft.has(k));
      node.setAttribute("aria-pressed", String(draft.has(k)));
    }
    refreshSummary();
  };

  // header
  const head = el("div", { className: "tg-head" },
    el("div", {}, el("h3", { id: "timeModalTitle" }, "시간대 선택"),
      el("p", {}, "한 칸은 30분입니다. 누르거나 드래그해 선택하세요.",
        el("span", { className: "tg-touch-hint" }, "왼쪽 시간 열을 쓸어 올리면 저녁 시간도 볼 수 있어요."))),
    el("button", { type: "button", className: "d-close", "aria-label": "닫기", onclick: closeTimeModal }, icon("close")));

  // mode bar + legend
  const mkModeBtn = (mode, text) => {
    const b = el("button", {
      type: "button", className: "chip-tog", "aria-pressed": "false",
      onclick: () => { draftMode = mode; syncModeUI(); },
    }, text);
    modeButtons.set(mode, b);
    return b;
  };
  const toolbar = el("div", { className: "tg-toolbar" },
    el("div", { className: "tg-modes" },
      mkModeBtn("overlap", "일부 겹침"),
      mkModeBtn("fit", "모두 포함")),
    modeHint,
    busy.length ? el("span", { className: "tg-legend" }, el("i", { className: "tg-swatch" }), "현재 시간표") : "");

  // interactive grid
  const grid = el("div", { className: "tg-grid", role: "group", "aria-label": "요일별 시간대 선택. 방향키로 이동하고 스페이스로 선택합니다." });
  grid.append(el("div", { className: "tg-corner" }));
  DAYS.forEach((d, di) => {
    grid.append(el("button", {
      type: "button", className: "tg-day-hd", title: `${d}요일 전체 선택/해제`,
      onclick: () => {
        let allOn = true;
        for (let r = 0; r < TG_ROWS; r++) if (!draft.has(`${di}:${TG_START + r * TG_STEP}`)) { allOn = false; break; }
        for (let r = 0; r < TG_ROWS; r++) {
          const k = `${di}:${TG_START + r * TG_STEP}`;
          if (allOn) draft.delete(k); else draft.add(k);
        }
        syncCells();
      },
    }, d));
  });

  for (let r = 0; r < TG_ROWS; r++) {
    const m = TG_START + r * TG_STEP;
    const isHalf = m % 60 !== 0;
    if (!isHalf) {
      grid.append(el("button", {
        type: "button", className: "tg-time-hd", title: `${hhmm(m)}~${hhmm(m + 60)} 월~금 선택/해제`,
        onclick: () => {
          const keys = [];
          for (let di = 0; di < 5; di++) { keys.push(`${di}:${m}`, `${di}:${m + TG_STEP}`); }
          const allOn = keys.every((k) => draft.has(k));
          keys.forEach((k) => (allOn ? draft.delete(k) : draft.add(k)));
          syncCells();
        },
      }, hhmm(m)));
    } else {
      grid.append(el("div", { className: "tg-time-hd half", "aria-hidden": "true" }));
    }
    for (let di = 0; di < DAYS.length; di++) {
      const k = `${di}:${m}`;
      const cls = "tg-cell" + (isHalf ? " half" : "") + (isBusy(di, m) ? " busy" : "") + (draft.has(k) ? " on" : "");
      const label = `${DAYS[di]} ${hhmm(m)}~${hhmm(m + TG_STEP)}` + (isBusy(di, m) ? " · 수업 있음" : "");
      const cell = el("button", { type: "button", className: cls, title: label,
        "aria-label": label, "aria-pressed": String(draft.has(k)), tabIndex: r || di ? -1 : 0 });
      cell.dataset.day = String(di);
      cell.dataset.row = String(r);
      cell.dataset.key = k;
      cellMap.set(k, cell);
      grid.append(cell);
    }
  }

  // Arrow keys move the single tab stop. Pointer gestures are handled below.
  grid.addEventListener("keydown", (e) => {
    const cell = e.target.closest(".tg-cell");
    if (!cell) return;
    const step = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (!step) return;
    e.preventDefault();
    const day = Number(cell.dataset.day) + step[0];
    const min = TG_START + (Number(cell.dataset.row) + step[1]) * TG_STEP;
    const next = cellMap.get(`${day}:${min}`);
    if (!next) return;
    cell.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
  grid.addEventListener("click", (e) => {
    const cell = e.target.closest(".tg-cell");
    if (!cell || e.detail !== 0) return; // keyboard / assistive activation
    const k = cell.dataset.key;
    if (draft.has(k)) draft.delete(k); else draft.add(k);
    syncCells();
  });

  // drag rectangle paint (mouse + touch)
  let drag = null;
  const applyRect = (d1, r1) => {
    if (!drag) return;
    draft.clear();
    for (const k of drag.base) draft.add(k);
    const dMin = Math.min(drag.d0, d1), dMax = Math.max(drag.d0, d1);
    const rMin = Math.min(drag.r0, r1), rMax = Math.max(drag.r0, r1);
    for (let d = dMin; d <= dMax; d++) {
      for (let r = rMin; r <= rMax; r++) {
        const k = `${d}:${TG_START + r * TG_STEP}`;
        if (drag.adding) draft.add(k); else draft.delete(k);
      }
    }
    syncCells();
  };
  const onDown = (e) => {
    const cell = e.target.closest?.(".tg-cell");
    if (!cell || (e.button !== undefined && e.button !== 0)) return;
    e.preventDefault();
    grid.querySelector(".tg-cell[tabindex='0']").tabIndex = -1;
    cell.tabIndex = 0;
    cell.focus({ preventScroll: true });
    const d0 = Number(cell.dataset.day), r0 = Number(cell.dataset.row);
    drag = { d0, r0, adding: !draft.has(cell.dataset.key), base: new Set(draft) };
    applyRect(d0, r0);
  };
  const onMove = (e) => {
    if (!drag) return;
    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".tg-cell");
    if (!hit) return;
    applyRect(Number(hit.dataset.day), Number(hit.dataset.row));
  };
  const onUp = () => { drag = null; };
  grid.addEventListener("pointerdown", onDown);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  _tgDragCleanup = () => {
    grid.removeEventListener("pointerdown", onDown);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  };

  // footer
  const foot = el("div", { className: "tg-foot" },
    summaryEl,
    el("div", { className: "tg-acts" },
      el("button", { type: "button", className: "ghost", onclick: () => { draft.clear(); syncCells(); } }, "초기화"),
      el("button", { type: "button", className: "ghost", onclick: closeTimeModal }, "취소"),
      el("button", {
        type: "button", id: "timeModalApply",
        onclick: () => {
          _timeCells = new Set(draft);
          _timeMode = draftMode;
          updateTimeFilterButton();
          closeTimeModal();
          updateFilterPending();
        },
      }, "적용")));

  modal.replaceChildren(head, toolbar, el("div", { className: "tg-body" }, grid), foot);
  syncModeUI();
  refreshSummary();
  modal.classList.remove("hidden");
  modal.showModal();
}

// ---------- search rail (name input + quick checks + foldable advanced filters) ----------
function buildFilters() {
  const form = $("#searchForm");
  const sel = (name) => el("select", { name, id: name });
  const labeled = (text, control) => el("label", {}, text, control);

  // always-visible search: matches course name OR professor
  form.append(el("input", {
    type: "text", name: "name", id: "name", className: "name-input",
    placeholder: "강좌명, 교수명, 과목 번호", "aria-label": "강좌명, 교수명 또는 교과목 번호",
  }));

  // always-visible quick filter toggles (visible even when advanced filters are collapsed)
  // (#timedOnly lives on the search-results meta row in partials/main.html)
  const empty = el("input", { type: "checkbox", id: "emptyOnly" });     // only classes that fit the free slots
  const seat = el("input", { type: "checkbox", id: "seatsOnly" });      // only 여석(정원−신청) 있음
  const eng = el("input", { type: "checkbox", id: "englishOnly" });     // only 영어강의
  const sw = el("input", { type: "checkbox", id: "switchableOnly" });   // only 평가방식 전환가능
  const cancel = el("input", { type: "checkbox", id: "cancelOnly" });   // only 취소여석 배지
  form.append(el("div", { className: "quick-checks" },
    el("label", {}, empty, " 빈 시간만"),
    el("label", {}, seat, " 여석 있음"),
    el("label", {}, eng, " 영어강의만"),
    el("label", {}, sw, " 평가방식 전환 가능"),
    el("label", {}, cancel, " 취소여석만")));

  // advanced filters, smoothly expanded/collapsed by #filterToggle
  const adv = el("div", { className: "adv", id: "advFilters", inert: true });
  const grid = el("div", { className: "adv-grid" });
  grid.append(labeled("연도", sel("year")));
  grid.append(labeled("학기", sel("term")));
  const dept = el("input", { type: "text", name: "department", id: "department", placeholder: "학과명" });
  dept.setAttribute("list", "deptList");
  const deptLabel = labeled("학과", dept);
  deptLabel.append(el("datalist", { id: "deptList" }));
  grid.append(deptLabel);
  grid.append(labeled("강의실", el("input", { type: "text", name: "roomFilter", id: "roomFilter", placeholder: "예: 38 또는 38-422" })));
  grid.append(labeled("학점", el("select", { name: "credits", id: "credits" },
    el("option", { value: "" }, "전체"),
    el("option", { value: "1" }, "1학점"),
    el("option", { value: "2" }, "2학점"),
    el("option", { value: "3" }, "3학점"),
    el("option", { value: "4+" }, "4학점 이상"))));
  const timeBtn = el("button", {
    type: "button", id: "timeFilterBtn", className: "time-filter-btn", "aria-haspopup": "dialog",
    onclick: openTimeModal,
  }, "시간 설정");
  const timeClr = el("button", {
    type: "button", id: "timeFilterClear", className: "time-filter-clear",
    title: "시간대 조건 초기화", "aria-label": "시간대 조건 초기화", hidden: true,
    onclick: () => { _timeCells.clear(); updateTimeFilterButton(); updateFilterPending(); },
  }, icon("close", "is-sm"));
  grid.append(el("div", { className: "time-field" }, "시간대",
    el("div", { className: "time-filter-ctl" }, timeBtn, timeClr)));
  adv.append(grid);

  for (const [id, label] of [["dayChips", "요일"], ["levelChips", "과정"], ["typeChips", "이수구분"],
    ["gradeChips", "학년"], ["gradingChips", "평가방식"]]) {
    adv.append(el("div", { className: "adv-row" },
      el("span", { className: "adv-label" }, label),
      el("div", { className: "chips", id, role: "group", "aria-label": label })));
  }

  form.append(adv);

  form.append(el("p", { id: "filterPending", className: "scope-note", role: "status" }));
  form.append(el("button", { type: "submit", className: "primary" }, icon("search"), "검색"));
  // collapsed advanced filters still say what they narrow the search by (below the
  // submit button, so appearing on blur never moves the button under the pointer)
  form.append(el("button", { type: "button", id: "filterSummary", className: "filter-summary",
    hidden: true, onclick: () => setAdvancedOpen(true) }));
  updateTimeFilterButton();
}
// multi-select chip row: click toggles .on; currentFilters reads the selected set
function fillChips(containerId, tokens, labelOf = (t) => t) {
  const box = $("#" + containerId); if (!box) return;
  box.replaceChildren();
  tokens.forEach((t) => {
    const chip = el("span", { className: "chip-tog", "aria-pressed": "false" }, labelOf(t));
    chip.dataset.value = t;
    chip.addEventListener("click", () => {
      chip.setAttribute("aria-pressed", String(chip.classList.toggle("on")));
      chip.dispatchEvent(new Event("change", { bubbles: true }));   // -> updateFilterPending
    });
    activatable(chip);
    box.append(chip);
  });
}
// smooth open/close of the advanced filters. A forced reflow commits the start
// value so the max-height transition runs; once open, the clamp is dropped
// (.open -> max-height:none) so the content can reflow (e.g. chips wrapping).
// conditions edited since the last search: the results still show the old scope
// the advanced conditions currently set, as short labels (시간 배정만 has its own toggle)
function filterSummaryParts() {
  const f = $("#searchForm"); if (!f) return [];
  const parts = [];
  const val = (n) => (f.elements[n]?.value || "").trim();
  const opt = (id) => { const s = $("#" + id); return s && s.value !== "" ? (s.selectedOptions?.[0]?.textContent || s.value).trim() : ""; };
  if (val("department")) parts.push(val("department"));
  const days = [...$$("#dayChips .chip-tog.on")].map((c) => c.textContent.trim());
  if (days.length) parts.push(`${days.join("·")}요일`);
  const ivs = selectedTimeIntervals();
  if (ivs.length) parts.push(`시간 ${formatTimeIntervals(ivs, 1)}`);
  for (const id of ["levelChips", "typeChips", "gradeChips", "gradingChips"])
    parts.push(...[...$$(`#${id} .chip-tog.on`)].map((c) => c.textContent.trim()));
  if (opt("credits")) parts.push(opt("credits"));
  if (val("roomFilter")) parts.push(`강의실 ${val("roomFilter")}`);
  return parts;
}
function updateFilterSummary() {
  const btn = $("#filterSummary"); if (!btn) return;
  const open = $("#advFilters")?.classList.contains("open");
  const parts = open ? [] : filterSummaryParts();
  btn.hidden = !parts.length;
  btn.textContent = parts.length
    ? `상세 조건 ${parts.length}개: ${parts.slice(0, 5).join(" · ")}${parts.length > 5 ? ` 외 ${parts.length - 5}개` : ""}`
    : "";
}
function updateFilterPending() {
  updateFilterSummary();
  const dirty = !!lastFilters && JSON.stringify(currentFilters()) !== JSON.stringify(lastFilters);
  if ($("#filterPending")) $("#filterPending").textContent = dirty
    ? "변경한 조건은 검색을 누르면 적용됩니다." : "";
}
function setAdvancedOpen(open) {
  const adv = $("#advFilters"); if (!adv) return;
  adv.inert = !open;
  $("#filterToggle").textContent = open ? "상세 검색 닫기" : "상세 검색";
  $("#filterToggle").setAttribute("aria-expanded", String(open));
  if (open) {
    adv.classList.add("open");
    adv.style.maxHeight = "0px";
    void adv.offsetHeight;
    adv.style.maxHeight = adv.scrollHeight + "px";
    const done = (e) => {
      if (e.propertyName !== "max-height") return;
      adv.style.maxHeight = "";   // fall back to .open { max-height:none }
      adv.removeEventListener("transitionend", done);
    };
    adv.addEventListener("transitionend", done);
    setTimeout(() => { adv.style.maxHeight = ""; }, 350);   // fallback if no transitionend
  } else {
    adv.style.maxHeight = adv.scrollHeight + "px";   // from auto -> explicit, so 0 animates
    void adv.offsetHeight;
    adv.classList.remove("open");
    adv.style.maxHeight = "0px";
  }
  updateFilterSummary();
}

// ---------- init ----------
function fillSelects() {
  const year = $("#year");
  year.append(el("option", { value: "" }, "전체"));
  const term = $("#term");
  term.append(el("option", { value: "" }, "전체"));
  fillChips("dayChips", DAYS.map((_, i) => String(i)), (i) => DAYS[Number(i)]);
  // admin panels (refresh, 인원 추이 collection) — absent on a production page
  for (const sel of [$("#refreshTerm"), $("#cntTerm")].filter(Boolean)) {
    sel.append(el("option", { value: "" }, "전체 All"));
    ADMIN_TERMS.forEach((t) => sel.append(el("option", { value: t.code }, t.label)));
  }
  const md = $("#mDay");
  md.append(el("option", { value: "" }, "요일 미정"));
  DAYS.forEach((d, i) => md.append(el("option", { value: i }, `${d}요일`)));
}

function _fillYearTermSelects(yearSel, termSel, items) {
  for (const sel of [yearSel, termSel])          // keep only the "전체" placeholder
    for (const o of [...sel.options]) if (o.value) o.remove();
  [...new Set(items.map((x) => x.year))].sort().reverse()
    .forEach((y) => yearSel.append(el("option", { value: y }, y)));
  const seen = new Set();
  items.forEach((x) => {
    if (seen.has(x.term)) return;
    seen.add(x.term);
    termSel.append(el("option", { value: x.term }, shortTermLabel(x.term)));
  });
}

async function loadTerms() {
  const { terms } = await dataIndex();
  _fillYearTermSelects($("#year"), $("#term"), terms);
  applySearchDefaults();
  migrateSemesters();                       // backfill sems + default cur now that catalog is loaded
  applySemesterDates();                     // the calendar range follows the (now known) semester
  const [cy, ct] = String(meta.cur || "").split("|");
  if (cy && $("#year")) $("#year").value = cy;     // toggle is the source of truth for scope
  if (ct && $("#term")) $("#term").value = ct;
  updateScope();
  renderSheets();                           // re-render now that sems/cur are known
  renderTT(); refreshCardStates(); updateUndoButtons();
}

// config.js: map a friendly term default (1학기 / spring / code) to a term code
const TERM_ALIASES = {
  "1학기": "U000200001U000300001", "spring": "U000200001U000300001", "1": "U000200001U000300001",
  "2학기": "U000200002U000300001", "fall": "U000200002U000300001", "2": "U000200002U000300001",
  "여름": "U000200001U000300002", "여름학기": "U000200001U000300002", "summer": "U000200001U000300002",
  "겨울": "U000200002U000300002", "겨울학기": "U000200002U000300002", "winter": "U000200002U000300002",
};
function resolveTermDefault(v) {
  v = (v || "").toString().trim();
  if (!v) return "";
  if (SEMESTER_LABEL[v]) return v;                 // already a raw code
  return TERM_ALIASES[v.toLowerCase()] || "";
}
// apply config defaults to the year/term selects (only if that option exists)
function applySearchDefaults() {
  const yEl = $("#year"), tEl = $("#term");
  const y = (window.SEARCH_DEFAULT_YEAR || "").toString().trim();
  if (y && yEl && [...yEl.options].some((o) => o.value === y)) yEl.value = y;
  const t = resolveTermDefault(window.SEARCH_DEFAULT_TERM);
  if (t && tEl && [...tEl.options].some((o) => o.value === t)) tEl.value = t;
}

// dataIndex() never rejects (it falls back to an empty index), so these loaders
// need no try/catch; fillChips skips a missing container.
async function loadDepartments() {
  const { departments } = await dataIndex();
  const dl = $("#deptList"); if (!dl) return;   // autocomplete is optional
  dl.replaceChildren(...departments.map((d) => el("option", { value: d })));
}

// 과정 (level) and 이수구분 (type) come from the same classification list.
// 과정 collapses graduate subtypes (석사/박사/석박사통합/대학원) into "대학원".
const LEVELS = ["학사", "대학원", "석박사통합", "석사", "박사"];
const GRAD_LEVELS = ["대학원", "석박사통합", "석사", "박사"];
const TYPE_ORDER = ["전필", "전선", "교양", "교직", "일선", "공통", "학석사통합", "논문"];
async function loadClassifications() {
  const { classifications } = await dataIndex();
  const levels = [];
  if (classifications.includes("학사")) levels.push("학사");
  if (classifications.some((t) => GRAD_LEVELS.includes(t))) levels.push("대학원");
  fillChips("levelChips", levels);
  const rank = (t) => { const i = TYPE_ORDER.indexOf(t); return i === -1 ? TYPE_ORDER.length : i; };
  const types = classifications
    .filter((t) => !LEVELS.includes(t))
    .sort((a, b) => rank(a) - rank(b) || _collate(a, b));
  fillChips("typeChips", types);
}

// 학년: raw '0' (대학원/미지정)은 별도 칩을 두지 않고 전체 미선택으로 검색한다.
// 5·6년제(건축·약학) 5/6학년은 검색 칩에서 "5학년 +" 하나로 묶는다(소수 과목).
const gradeBucket = (g) => {
  const s = String(g ?? "");
  const n = parseInt(s, 10);
  return n >= 5 ? "5학년 +" : s;
};
const gradeLabel = (g) => {
  if (g === "6") return "6학년";   // 약학 6년제: 원본은 접미사 없는 '6'
  return g;
};
async function loadGrades() {
  const { grades } = await dataIndex();
  const buckets = [...new Set(grades.filter((g) => g && g !== "0").map(gradeBucket))];
  buckets.sort((a, b) => (parseInt(a, 10) || 99) - (parseInt(b, 10) || 99));
  fillChips("gradeChips", buckets, gradeLabel);
}

// 평가방식 (성적부여형태): 미수집 데이터셋(index.json에 gradings 없음)이어도 칩은
// 항상 뜨도록 고정 목록으로 폴백; 필터 결과가 빈 것은 데이터 부재의 올바른 표현.
const GRADING_FALLBACK = ["A~F", "S/U", "S+/S/U"];
async function loadGradings() {
  const { gradings } = await dataIndex();
  fillChips("gradingChips", gradings.length ? gradings : GRADING_FALLBACK);
}

async function loadStatus() {
  if (!$("#status")) return;   // status line is dev-only (absent on the production page)
  try {
    const s = _validateStatus(await api("/api/status"));
    const c = s.counts;
    let txt = `강좌 ${c.classes} · 시간셀 ${c.slots} · 학기 ${c.terms}`;
    if (s.backend) txt += ` · DB ${s.backend}`;
    if (s.last_run && s.last_run.finished_at)
      txt += ` · 최근 갱신 ${s.last_run.finished_at} (${s.last_run.status})`;
    $("#status").textContent = txt;
    return s;
  } catch {
    // no backend (static host): summarise from the data index instead
    const { terms } = await dataIndex();
    const total = terms.reduce((n, t) => n + (t.count || 0), 0);
    $("#status").textContent = `강좌 ${total} · 학기 ${terms.length}`;
  }
}

// ---------- time-assigned % ----------
let timeStats = [];
async function loadTimeStats() {
  if (!$("#statTerm")) return;   // stats panel — absent on a production page
  try {
    const payload = await api("/api/timestats");
    _assertJson(_isRecord(payload), "time statistics response", "expected an object");
    timeStats = _validateTimeStats(payload.stats || []);
    const ysel = $("#statYear"), tsel = $("#statTerm");
    const keepY = ysel.value, keepT = tsel.value;
    ysel.replaceChildren(el("option", { value: "" }, "전체 All"));
    tsel.replaceChildren(el("option", { value: "" }, "전체 All"));
    _fillYearTermSelects(ysel, tsel, timeStats);
    ysel.value = keepY; tsel.value = keepT;  // preserve selection across reloads
    ysel.onchange = tsel.onchange = renderTimeStat;
    renderTimeStat();
  } catch { /* stats optional */ }
}
function renderTimeStat() {
  const yEl = $("#statYear"), tEl = $("#statTerm");
  if (!yEl || !tEl) return;   // stats panel absent
  const yv = yEl.value, tv = tEl.value;  // "" = all
  let total = 0, timed = 0;
  for (const s of timeStats) {
    if ((!yv || s.year === yv) && (!tv || s.term === tv)) {
      total += s.total; timed += s.timed;
    }
  }
  const pct = total ? (timed / total) * 100 : 0;
  $("#statPct").textContent = total ? pct.toFixed(1) + "%" : "데이터 없음";
  $("#statBar").style.width = pct + "%";
  $("#statDetail").textContent = total
    ? `시간 있음 ${timed} · 시간미정 ${total - timed} · 전체 ${total}`
    : "DB를 새로고침하세요";
}

// ---------- search (client-side over the JSON data layer) ----------
const PAGE_SIZE = 100;
let searchOffset = 0, searchTotal = 0;
let lastFilters = null;   // null until a search runs; what export reuses

function currentFilters() {
  const f = $("#searchForm");
  const val = (n) => f.elements[n].value.trim();
  const chipVals = (id) => [...$$(`#${id} .chip-tog.on`)].map((c) => c.dataset.value);
  return {
    year: val("year") || null, term: val("term") || null,
    name: val("name"), department: val("department"),
    classifications: chipVals("typeChips"),   // 이수구분 (전필/전선/교양…)
    levels: chipVals("levelChips"),            // 과정 (학사/대학원)
    grades: chipVals("gradeChips"),
    gradings: chipVals("gradingChips"),        // 평가방식 (A~F / S/U / S+/S/U)
    days: chipVals("dayChips").map(Number),    // 요일 다중 선택 (0..5)
    timeSlots: selectedTimeIntervals(),        // 시간대 그리드 선택 구간
    timeMode: _timeMode,
    credits: (() => { const v = val("credits"); return v === "" ? null : (v === "4+" ? "4+" : Number(v)); })(),
    room: val("roomFilter"),
    englishOnly: $("#englishOnly")?.checked || false,
    switchableOnly: $("#switchableOnly")?.checked || false,   // 평가방식 전환가능만
    emptyOnly: $("#emptyOnly")?.checked || false,
    timedOnly: $("#timedOnly")?.checked || false,
    seatsOnly: $("#seatsOnly")?.checked || false,
    cancelOnly: $("#cancelOnly")?.checked || false,   // 취소여석 배지만
  };
}

let _searchSeq = 0;
async function doSearch(e) {
  if (e) e.preventDefault();
  const seq = ++_searchSeq;
  if (_indexFailed) {                 // the first load failed: retry it and refill the filters
    await dataIndex();
    if (seq !== _searchSeq) return;
    if (!_indexFailed) await Promise.all([loadTerms(), loadDepartments(),
      loadClassifications(), loadGrades(), loadGradings()]);
    if (seq !== _searchSeq) return;
  }
  searchOffset = 0;
  if (!$("#wishPane")?.classList.contains("hidden")) toggleWishPanel(false);   // show the new results
  lastFilters = currentFilters();
  $("#resultCount").textContent = "검색 중…";
  const data = await searchLocal(lastFilters, { limit: PAGE_SIZE, offset: 0 });
  if (seq !== _searchSeq) return;
  searchTotal = data.total;
  renderResults(data.classes, false);
  updateResultMeta();
  updateScope();
  updateFilterPending();
  updateTermState(lastFilters);
  if (e) {
    if ($("#results")) $("#results").scrollTop = 0;
    if ($("#advFilters")?.classList.contains("open")) {
      if (e.type === "submit") setAdvancedOpen(false);
      if (stackedLayout()) $(".result-bar")?.scrollIntoView({ block: "start" });
    }
  }
}
// one line about an upcoming term's data: how much of the timetable is published
async function updateTermState(f) {
  const box = $("#termState"); if (!box) return;
  box.textContent = "";
  if (!f?.year || !f?.term) return;
  const meta = (await dataIndex()).terms.find((t) => t.year === f.year && t.term === f.term);
  if (meta?.status !== "upcoming") return;
  const rows = await termRows(f.year, f.term);
  const timed = rows.filter((c) => (c.slots || []).some((x) => x.start_time)).length;
  const roomed = rows.some((c) => (c.slots || []).some((x) => x.room));
  if (lastFilters !== f) return;                  // a newer search took over
  box.textContent = [`${meta.label} 예비 편람`, `시간 확정 ${timed.toLocaleString()} / ${rows.length.toLocaleString()}개`,
    roomed ? null : "강의실 미공개", "수강신청 전"].filter(Boolean).join(" · ");
}

// header scope line: "2026 여름학기 · 357개 강좌" for the searched year/term
function updateScope() {
  const info = $("#scopeInfo"); if (!info || !_dataIndex) return;
  const y = lastFilters ? lastFilters.year : $("#year")?.value;
  const t = lastFilters ? lastFilters.term : $("#term")?.value, terms = _dataIndex.terms;
  if (lastFilters && (!y || !t)) {
    info.textContent = `${y || "전체 연도"} · ${t ? shortTermLabel(t) : "전체 학기"}`;
    return;
  }
  let m;
  if (y && t) m = terms.find((x) => x.year === y && x.term === t);
  else if (t) m = terms.find((x) => x.term === t);
  else if (y) m = terms.find((x) => x.year === y);
  m = m || terms[0];
  if (!m) { info.textContent = ""; return; }
  const sameAsHeader = $("#headerSem")?.firstChild && `${m.year}|${m.term}` === meta.cur;
  info.textContent = sameAsHeader
    ? `${(m.count || 0).toLocaleString()}개 강좌`
    : `${m.label} · ${(m.count || 0).toLocaleString()}개 강좌`;
}

let _loadingMore = false;
async function loadMore() {
  if (_loadingMore) return;
  _loadingMore = true;
  const seq = _searchSeq;
  const nextOffset = searchOffset + PAGE_SIZE;
  try {
    const data = await searchLocal(lastFilters, { limit: PAGE_SIZE, offset: nextOffset });
    if (seq !== _searchSeq) return;
    searchOffset = nextOffset;
    renderResults(data.classes, true);
    updateResultMeta();
  } finally {
    _loadingMore = false;
  }
}

// 0 results: say so in the list and offer the next step
function renderNoResults(f) {
  const ul = $("#results"); if (!ul) return;
  const acts = [];
  if (f.name) acts.push(el("button", { type: "button", className: "wish-mini", onclick: () => {
    location.hash = "explore";
    const q = $("#exploreQ");
    if (q) { q.value = f.name; q.dispatchEvent(new Event("input")); }
  } }, "강의탐색에서 전체 학기로 찾기"));
  const advanced = hasOtherFilters({ ...f, name: "" }) || f.credits != null || !!f.room
    || f.englishOnly || f.emptyOnly || f.timedOnly;
  if (advanced) acts.push(el("button", { type: "button", className: "wish-mini", onclick: () => {
    clearAdvancedFilters(); doSearch();
  } }, "상세 조건 해제"));
  const scope = f.year && f.term ? semLabel(`${f.year}|${f.term}`) : "선택한 범위";
  ul.replaceChildren(el("li", { className: "no-results" },
    el("div", {}, `${scope}에는 ${f.name ? `‘${f.name}’에 맞는 ` : ""}강좌가 없습니다.`),
    ...(acts.length ? [el("div", { className: "nr-acts" }, ...acts)] : [])));
}
// clear the 상세 검색 conditions, keeping the name, year and term
function clearAdvancedFilters() {
  const form = $("#searchForm");
  for (const ctl of $$("#advFilters input, #advFilters select")) {
    if (["year", "term"].includes(ctl.name || ctl.id)) continue;
    if (ctl.type === "checkbox") ctl.checked = false; else ctl.value = "";
  }
  for (const chip of $$("#advFilters .chip-tog.on")) { chip.classList.remove("on"); chip.setAttribute("aria-pressed", "false"); }
  setTimeSelectionFromIntervals([]);
  form?.dispatchEvent(new Event("change"));
}
function updateResultMeta() {
  const loaded = lastResults.length;
  $("#resultCount").textContent = `${loaded} / ${searchTotal}건 검색됨`;
  const f = lastFilters;
  const failed = [..._failedTerms].some((key) => {
    const [y, t] = key.split("|");
    return f && (!f.year || f.year === y) && (!f.term || f.term === t);
  });
  const unavailable = _indexFailed || failed;
  if (unavailable) $("#resultCount").textContent = loaded
    ? `${loaded}건 표시 · 일부 학기 자료를 불러오지 못했습니다`
    : "강좌 자료를 불러오지 못했습니다";
  $("#retrySearch")?.classList.toggle("hidden", !unavailable);
  if (!unavailable && f && searchTotal === 0) renderNoResults(f);
  for (const id of ["expXlsx", "expCsv"]) if ($("#" + id)) $("#" + id).disabled = unavailable || !f || !searchTotal;
  $("#loadMore").classList.toggle("hidden", loaded >= searchTotal);
  $("#shareSearch")?.classList.toggle("hidden", lastFilters === null);
}

// export the full filtered result set, built client-side (no backend needed)
async function exportSearch(fmt) {
  if (lastFilters === null) {
    notify("먼저 강좌를 검색하세요. 검색한 결과만 내보낼 수 있습니다.");
    return;
  }
  if (searchTotal === 0) { notify("검색 결과가 없습니다."); return; }
  const { classes } = await searchLocal(lastFilters, { limit: null });
  if (fmt === "csv") {
    downloadBlob(new Blob(["﻿" + rowsToCsv(classes)],
      { type: "text/csv;charset=utf-8" }), "classes.csv");
  } else {
    await rowsToXlsx(classes);
  }
}

let lastResults = [];
// "신청 12 / 정원 30 (재학생 20·신입생 10) · 장바구니 40 · 경쟁률 1.33:1". Before
// registration (an upcoming term, every count still 0) only the quota is useful.
function termStatus(c) {
  return (_dataIndex?.terms || []).find((t) => t.year === c.year && t.term === c.term)?.status || "";
}
// an upcoming term before registration: every count is a meaningless 0
function precount(c) {
  return termStatus(c) === "upcoming"
    && ![c.applied, c.cart, c.enrolled].some((v) => v != null && Number(v) > 0);
}
function seatSummary(c) {
  if (c.quota == null) return "";
  const split = c.quota_returning != null
    ? ` (재학생 ${c.quota_returning}·신입생 ${c.quota - c.quota_returning})` : "";
  if (precount(c)) return `정원 ${c.quota}${split}`;
  let out = `${c.applied != null ? `신청 ${c.applied} / ` : ""}정원 ${c.quota}${split}`;
  if (c.cart != null) {
    out += ` · 장바구니 ${c.cart}`;
    const cart = Number(c.cart), quota = Number(c.quota);
    if (Number.isFinite(cart) && quota > 0) out += ` · 경쟁률 ${(cart / quota).toFixed(2)}:1`;
  }
  return out;
}
function renderResults(classes, append = false) {
  const ul = $("#results");
  if (!append) { ul.replaceChildren(); lastResults = []; }
  lastResults = lastResults.concat(classes);
  const inTT = new Set(timetable.map(classKey));
  for (const c of classes) {
    const added = inTT.has(classKey(c));
    const times = slotSummary(c.slots);
    const sem = `${c.year || ""} ${shortTermLabel(c.term)}`.trim();
    const seats = seatSummary(c);
    const card = el("li", { className: "rcard", "data-class-key": classKey(c) });
    card.addEventListener("click", () => openDetail(c));        // open the detail drawer
    activatable(card, `${c.name} ${c.professor || ""} 상세 보기`);
    card.addEventListener("mouseenter", () => startHoverPreview(c));
    card.addEventListener("mouseleave", cancelHoverPreview);
    const bar = el("span", { className: "rbar" }); bar.style.background = colorFor(c);
    const addBtn = el("button", {
      className: "radd" + (added ? " added" : ""), title: added ? "시간표에서 빼기" : "시간표에 담기",
      "aria-label": added ? `${c.name} 시간표에서 빼기` : `${c.name} 시간표에 담기`,
      onclick: (e) => { e.stopPropagation(); added ? removeFromTT(c) : addToTT(c); },
    }, added ? icon("check") : "담기");
    const wished = inWish(c);
    const wishBtn = el("button", {
      className: "rwish" + (wished ? " on" : ""),
      title: wished ? "찜 해제" : "찜하기", "aria-pressed": String(wished),
      "aria-label": `${c.name} ${wished ? "찜 해제" : "찜하기"}`,
      onclick: (e) => { e.stopPropagation(); toggleWish(c); },
    }, icon("star"));
    const tags = [];
    if (c.language === "영어") tags.push(el("span", { className: "rtag eng" }, "영어"));
    if (c.status === "폐강대상") tags.push(el("span", { className: "rtag warn" }, "폐강대상"));
    // 취소여석: 정원이 찼다가 취소로 자리가 난 강좌 (지정 시간대에만 신청 가능)
    if (c.cancel_vacancy === 1) tags.push(el("span", { className: "rtag cancel" }, "취소여석"));
    // A~F가 기본이므로 S/U 계열만 태그로 표시; 전환가능은 별도 태그
    if (c.grading && c.grading !== "A~F") tags.push(el("span", { className: "rtag su" }, c.grading));
    if (c.grading_switch === "Y") tags.push(el("span", { className: "rtag sw" }, "전환가능"));
    card.append(bar,
      el("div", { className: "rbody" },
        el("div", { className: "rname" }, c.name,
          c.lt_no ? el("span", { className: "rsec" }, `${c.lt_no}분반`) : "", ...tags),
        el("div", { className: "rmeta" },
          `${sem ? sem + " · " : ""}${c.professor || "교수 미정"} · ${c.department || "-"} · ${c.credits ?? "?"}학점`,
          ...(c.room ? [" · ", roomLinks(c.room)] : [])),
        el("div", { className: "rtime" }, times.length ? times.join("  ·  ") : "시간미정"),
        ...(seats ? [el("div", { className: "rseats" }, seats)] : [])),
      el("div", { className: "r-actions" }, wishBtn, addBtn));
    ul.append(card);
  }
}

// "월 09:00~10:15" chips from exact slots (dedupe identical times within a day)
function slotSummary(slots) {
  const byDay = new Map();
  for (const s of slots || []) {
    if (s.day_index == null || !s.start_time) continue;
    if (!byDay.has(s.day_index)) byDay.set(s.day_index, new Set());
    byDay.get(s.day_index).add(`${s.start_time}~${s.end_time || ""}`);
  }
  const out = [];
  for (const [d, set] of [...byDay.entries()].sort((a, b) => a[0] - b[0]))
    out.push(`${DAYS[d]} ${[...set].join(", ")}`);
  return out;
}

// ---------- timetable sheets ----------
// ---------- timetable sheets (id-keyed; per-sheet storage + LRU memory) ----------
// function declarations (hoisted) so the early `let timetable = initSheets()` can call them
function activeId() { return meta.active >= 0 ? meta.ids[meta.active] : null; }
function _sheetKey(id) { return SHEET_PREFIX + id; }
function _storeReadEntries(key, source) {
  try { return _validateStoredEntries(JSON.parse(localStorage.getItem(key)), source); }
  catch { return []; }
}
function _storeWrite(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); _quotaWarned = false; }
  catch (e) { _onQuota(e); }
}
function _readSheet(id) { return _storeReadEntries(_sheetKey(id), `sheet ${id}`); }
function _onQuota(e) {                       // surface a full localStorage instead of silent data loss
  console.error("localStorage write failed (quota?)", e);
  if (!_quotaWarned) {
    _quotaWarned = true;
    notify("저장 공간이 가득 찼습니다. 새로 추가한 시간표가 저장되지 않을 수 있습니다. 사용하지 않는 시간표를 삭제해 주세요.");
  }
}
function _writeSheet(id, classes) { _storeWrite(_sheetKey(id), classes); }
// metadata write is rAF-coalesced: a bulk add/deleteSheet loop mutates `meta` many times
// per frame but persists ONCE. Was O(n²) — re-serializing the whole growing meta on every
// op. `meta` in memory is always authoritative; only the write to disk is deferred.
function _saveMetaNow() { _storeWrite(META_KEY, meta); }
function flushMeta() { _saveMeta.flush(); }
// LRU: bring a sheet's classes into memory (most-recent), flushing+dropping the
// least-recently-used ones beyond MAX_LIVE_SHEETS (never the active sheet).
function _loadSheet(id) {
  if (liveSheets.has(id)) { const v = liveSheets.get(id); liveSheets.delete(id); liveSheets.set(id, v); return v; }
  const classes = _readSheet(id);
  liveSheets.set(id, classes);
  _evict();
  return classes;
}
function _evict() {
  for (const id of [...liveSheets.keys()]) {
    if (liveSheets.size <= MAX_LIVE_SHEETS) break;
    if (id === activeId()) continue;
    _writeSheet(id, liveSheets.get(id));   // flush before dropping from memory
    liveSheets.delete(id);
  }
}

function initSheets() {
  try {
    const m = _validateSheetMeta(JSON.parse(localStorage.getItem(META_KEY)));
    if (m && m.ids.length) {
      // -1 = the current semester has no sheet; clamping it to 0 would open another
      // semester's sheet after a reload (2026-12-17 usability test)
      meta = { active: m.active === -1 ? -1 : Math.min(Math.max(0, m.active | 0), m.ids.length - 1),
               ids: m.ids, names: m.names || {}, counts: m.counts || {}, seen: m.seen || {},
               nextId: m.nextId || (m.ids.reduce((mx, x) => (x > mx ? x : mx), 0) + 1),
               cur: m.cur || null, sems: m.sems || {} };
      return meta.active < 0 ? [] : _loadSheet(activeId());
    }
  } catch { /* fall through to migrate */ }
  // migrate v1 (all sheets in one key) or the legacy single timetable -> per-sheet
  meta = { active: 0, ids: [], names: {}, counts: {}, nextId: 1, seen: {}, cur: null, sems: {} };
  let v1 = null;
  try { v1 = JSON.parse(localStorage.getItem(SHEETS_KEY)); } catch { /* none */ }
  const v1Sheets = _isRecord(v1) && Array.isArray(v1.sheets) ? v1.sheets.filter(_isRecord) : [];
  if (v1Sheets.length) {
    v1Sheets.forEach((s, i) => {
      const id = meta.nextId++; meta.ids.push(id);
      meta.names[id] = s.name || `시간표 ${i + 1}`;
      const cls = _validateStoredEntries(s.classes, `legacy sheet ${i}`);
      meta.counts[id] = cls.length; _writeSheet(id, cls);
    });
    meta.active = Math.min(Math.max(0, v1.active | 0), meta.ids.length - 1);
  } else {
    let legacy = [];
    try { legacy = JSON.parse(localStorage.getItem(TT_KEY)) || []; } catch { /* none */ }
    legacy = _validateStoredEntries(legacy, "legacy timetable");
    const id = meta.nextId++; meta.ids = [id]; meta.names[id] = "시간표 1";
    meta.counts[id] = legacy.length; _writeSheet(id, legacy);
  }
  _saveMeta();
  return _loadSheet(activeId());
}
function _flushActiveSheet() {
  const id = activeId();
  if (id == null) return null;          // no active sheet (empty group) — nothing to persist
  liveSheets.set(id, timetable);        // keep the active array in the cache
  meta.counts[id] = timetable.length;
  _writeSheet(id, timetable);           // O(active sheet) — not every sheet
  _saveMeta();
  return id;
}
function saveTT() {
  const id = _flushActiveSheet();
  if (id != null) _emitAccountChange({ sheetId: id });
}
// copy the open sheet into a new sheet of the same semester ("시간표 1 복사")
function duplicateSheet() {
  const src = activeId(); if (src == null) return;
  const name = `${meta.names[src] || "시간표"} 복사`;
  const copy = timetable.map((c) => ({ ...c, slots: (c.slots || []).map((s) => ({ ...s })) }));
  addSheet();
  const id = activeId(); if (id == null || id === src) return;
  meta.names[id] = name;
  timetable.push(...copy);
  saveTT(); renderSheets(); renderTT(); refreshCardStates();
}
function switchSheet(i) {
  if (i === meta.active || i < 0 || i >= meta.ids.length) return;
  _flushActiveSheet();
  meta.active = i; timetable = _loadSheet(activeId());
  _saveMeta(); renderSheets(); renderTT(); refreshCardStates(); updateUndoButtons();
}
function addSheet() {
  if (meta.ids.length >= MAX_SHEETS) {
    notify(`시간표는 최대 ${MAX_SHEETS}개까지 만들 수 있습니다. 사용하지 않는 시간표를 삭제해 주세요.`);
    return;
  }
  _flushActiveSheet();
  if (meta.cur == null) meta.cur = defaultSemester();      // defensive: should be set at init
  const id = meta.nextId++;
  const n = meta.ids.filter((x) => meta.sems[x] === meta.cur).length + 1;  // Nth sheet *in this group*
  meta.ids.push(id);
  meta.sems[id] = meta.cur;
  meta.names[id] = `시간표 ${n}`; meta.counts[id] = 0;
  meta.active = meta.ids.length - 1;
  timetable = []; liveSheets.set(id, timetable); _evict();
  _writeSheet(id, timetable); _saveMeta();
  _emitAccountChange({ sheetId: id });
  renderSheets(); renderTT(); refreshCardStates();
}
// remove a set of sheet ids in ONE O(n) pass (not repeated O(n) splices -> O(n²)).
// Callers must keep the active sheet out of idSet, so at least one sheet always remains.
function _removeSheets(idSet) {
  const keptActive = activeId();            // survives unless this delete includes the active sheet
  meta.ids = meta.ids.filter((id) => !idSet.has(id));
  for (const id of idSet) {
    delete meta.names[id]; delete meta.counts[id]; delete meta.sems[id];
    liveSheets.delete(id);
    if (meta.seen) delete meta.seen[id];
    delete _sheetChanges[id];
    delete _undo[id]; delete _redo[id];
    try { localStorage.removeItem(_sheetKey(id)); } catch { /* ignore */ }
  }
  const ai = meta.ids.indexOf(keptActive);  // >=0 when the active sheet survived
  if (ai >= 0) {
    meta.active = ai;
  } else {
    // active was deleted: prefer a surviving sheet in the current semester group, else none
    const next = meta.ids.find((id) => meta.sems[id] === meta.cur);
    meta.active = next != null ? meta.ids.indexOf(next) : -1;
  }
  timetable = meta.active >= 0 ? _loadSheet(activeId()) : [];
  _saveMeta();
  _emitAccountChange({ deletedIds: [...idSet] });
  renderSheets(); renderTT(); refreshCardStates();
}
async function deleteSheet(i) {
  const id = meta.ids[i];
  if (id == null) return;
  const name = meta.names[id] || "시간표";
  const cnt = meta.counts[id] ?? 0;
  const detail = cnt > 0 ? `담겨 있는 ${cnt}개 강좌도 함께 삭제되며 되돌릴 수 없습니다.` : "삭제한 시간표는 되돌릴 수 없습니다.";
  if (!await askConfirmModal(`'${name}' 시간표를 삭제할까요?`, {
    title: "시간표 삭제", detail, okLabel: "삭제", danger: true,
  })) return;
  _removeSheets(new Set([id]));
}
// rename in place: the tab turns into a text box (Enter/blur saves, Esc cancels)
let _renamingId = null;
function renameSheet(i) {
  const id = meta.ids[i]; if (id == null) return;
  _renamingId = id;
  renderSheetsNow();
  const input = $("#ttSheets .sheet-rename");
  input?.focus(); input?.select();
}
function _finishRename(id, value, save) {
  if (_renamingId !== id) return;
  _renamingId = null;
  const name = (value || "").trim();
  if (save && name && name !== meta.names[id]) {
    meta.names[id] = name;
    _saveMeta();
    _emitAccountChange({ sheetId: id });
  }
  renderSheetsNow();
}
// rAF-coalesced: many mutations in one frame (e.g. a bulk addSheet loop) collapse
// into ONE rebuild instead of O(n²) rebuilds.
const renderSheets = _rafCoalesce(renderSheetsNow);
function _buildTab(id, i) {               // one tab node (metadata-only)
  const active = i === meta.active, name = meta.names[id] || "시간표";
  const main = el("button", {
    type: "button", className: "tt-sheet-main",
    title: name + (active ? " · 현재 시간표" : " · 전환"),
    onclick: () => { if (!active) switchSheet(i); },
  },
    el("span", { className: "sheet-name" }, name),
    ...(active ? [] : [el("span", { className: "sheet-count" }, String(meta.counts[id] ?? 0))]));
  if (active) main.setAttribute("aria-current", "true");
  const chg = _sheetChanges[id];
  if (chg) {
    const cnt = chg.chg.length + chg.rm.length;
    main.append(el("span", { className: "sheet-chg", title: `변경 ${cnt}건`, "aria-hidden": "true" }));
    main.setAttribute("aria-label", `${name} (변경 ${cnt}건)`);
  }
  if (id === _renamingId) {
    const input = el("input", { type: "text", className: "sheet-rename", value: name,
      "aria-label": "시간표 이름", maxLength: 40 });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); _finishRename(id, input.value, true); }
      else if (e.key === "Escape") { e.preventDefault(); _finishRename(id, input.value, false); }
    });
    input.addEventListener("blur", () => _finishRename(id, input.value, true));
    return el("div", { className: "tt-sheet" + (active ? " active" : "") }, input);
  }
  const tab = el("div", { className: "tt-sheet" + (active ? " active" : "") }, main);
  if (active) tab.append(el("button", { type: "button", className: "sheet-pen",
    title: "이름 변경", "aria-label": `${name} 이름 변경`, onclick: () => renameSheet(i) }, icon("edit")));
  tab.append(el("button", { type: "button", className: "sheet-x",
    title: "삭제", "aria-label": `${name} 삭제`, onclick: () => deleteSheet(i) }, icon("close")));
  return tab;
}
// past SHEET_TAB_LIMIT a tab strip is unusable + huge — switch to a compact picker
function _buildSheetPicker(group) {
  const sel = el("select", { className: "sheet-select",
    onchange: (e) => switchSheet(Number(e.target.value)) });
  group.forEach(({ id, i }) => {
    const o = el("option", { value: String(i) },
      `${meta.names[id] || "시간표"} (${meta.counts[id] ?? 0})${_sheetChanges[id] ? " (변경 있음)" : ""}`);
    if (i === meta.active) o.selected = true;
    sel.append(o);
  });
  return el("div", { className: "sheet-picker" },
    sel,
    el("button", { type: "button", className: "sheet-mini", title: "이름 변경", "aria-label": "이름 변경",
      onclick: () => renameSheet(meta.active) }, icon("edit")),
    el("button", { type: "button", className: "sheet-mini", title: "삭제", "aria-label": "삭제",
      onclick: () => deleteSheet(meta.active) }, icon("trash")),
    el("span", { className: "sheet-total" }, `${group.length}개`));
}
function _buildSemToggle() {
  const sel = el("select", {
    id: "semToggle", className: "sem-toggle", title: "학기 전환", "aria-label": "학기 전환",
    onchange: (e) => switchSemester(e.target.value),
  });
  for (const key of availableSemesters()) {
    const o = el("option", { value: key }, semLabel(key));
    if (key === meta.cur) o.selected = true;
    sel.append(o);
  }
  return sel;
}
function renderHeaderSem() {
  const host = $("#headerSem"); if (!host) return;
  host.replaceChildren(_buildSemToggle());
}
function switchSemester(key) {
  if (!key || key === meta.cur) return;
  _flushActiveSheet();
  meta.cur = key;
  const [y, t] = key.split("|");
  if ($("#year")) $("#year").value = y;          // sync search scope to the toggle…
  if ($("#term")) $("#term").value = t;          // …user may change it again afterward
  const idx = meta.ids.findIndex((id) => meta.sems[id] === key);   // first sheet of this group
  meta.active = idx;                              // -1 when the group is empty
  timetable = idx >= 0 ? _loadSheet(activeId()) : [];
  _saveMeta();
  renderSheets(); renderTT(); refreshCardStates(); updateUndoButtons();
  applySemesterDates();                           // the calendar range belongs to the semester
  doSearch();                                     // re-run search for the new year/term
}
function renderSheetsNow() {
  renderHeaderSem();
  const box = $("#ttSheets"); if (!box) return;
  box.replaceChildren();
  const group = meta.ids
    .map((id, i) => ({ id, i }))
    .filter((x) => meta.sems[x.id] === meta.cur);    // only sheets of the current semester
  const tabs = el("div", { className: "sheet-tabs" });
  if (group.length > SHEET_TAB_LIMIT) tabs.append(_buildSheetPicker(group));
  else group.forEach(({ id, i }) => tabs.append(_buildTab(id, i)));
  box.append(tabs, el("button", { type: "button", className: "tt-sheet add",
    title: "시간표 추가", "aria-label": "시간표 추가", onclick: addSheet }, icon("plus"), "추가"));
  if (activeId() != null) box.append(el("button", { type: "button", className: "tt-sheet add",
    title: "현재 시간표 복제", onclick: duplicateSheet }, icon("copy"), "복제"));
  const active = tabs.querySelector(".active");
  if (active && tabs.scrollWidth > tabs.clientWidth)
    tabs.scrollLeft = active.offsetLeft - (tabs.clientWidth - active.offsetWidth) / 2;
  updateScope();
  updateHero();
}

// hero header: active sheet name + class count (credit total is set in renderTT)
function updateHero() {
  const id = activeId();
  if (id == null) {
    if ($("#activeName")) $("#activeName").textContent = `${semLabel(meta.cur)} 시간표 없음`;
    if ($("#activeSub")) $("#activeSub").textContent = "시간표 없음";
    return;
  }
  const n = meta.counts[id] ?? (timetable ? timetable.length : 0);
  if ($("#activeName")) $("#activeName").textContent = (meta.names[id] || "시간표");
  if ($("#activeSub")) $("#activeSub").textContent = `${n}개 강좌`;
}

function _commitTT() {
  saveTT(); renderSheets(); renderTT(); refreshCardStates(); updateJumpButtons();
  if (detailClass) renderDetail();
}

function addToTT(c) {
  // Sheets are per semester: a class from another semester switches to (or creates)
  // that semester's sheet instead of being mixed into this one.
  let switched = false;
  if (!c.manual && c.year && semKey(c) !== meta.cur) {
    switchSemester(semKey(c));
    switched = true;
  }
  if (meta.active < 0) addSheet();          // empty group: create "시간표 1" under the current semester
  if (meta.active < 0) return;              // MAX_SHEETS prevented sheet creation
  if (timetable.some((x) => classKey(x) === classKey(c))) return;
  if ($("#blockOverlap")?.checked && overlapsBusy(c, timetableBusy())) {
    notify("이미 추가된 강좌와 시간이 겹쳐 추가하지 않았습니다.");
    return;
  }
  pushUndo();
  const sibling = c.manual ? null
    : timetable.find((x) => !x.manual && x.sbjt_cd === c.sbjt_cd && classKey(x) !== classKey(c));
  const clashes = clashingEntries(c).filter((x) => x !== sibling);
  timetable.push(entryFrom(c));
  _commitTT();
  const clashNote = clashes.length
    ? ` · 시간 겹침: ${clashes.slice(0, 2).map((x) => x.name).join(", ")}${clashes.length > 2 ? ` 외 ${clashes.length - 2}개` : ""}`
    : "";
  if (sibling) {
    showToast(`같은 과목(${sibling.lt_no}분반)이 이미 있습니다${clashNote}`, [
      { label: `${sibling.lt_no}분반을 이걸로 바꾸기`, onClick: () => removeFromTT(sibling) },
      { label: "둘 다 두기", onClick: () => {} },
    ], { sticky: true });
    return;
  }
  // the timetable is off screen on phones and on every other tab: say where it went
  const away = currentPage() !== "timetable";
  if (switched || clashNote || (!c.manual && (stackedLayout() || away))) {
    const where = `${switched ? `${semLabel(meta.cur)} 시간표로 전환해 ` : ""}${meta.names[activeId()] || "시간표"}에 담았습니다`;
    showToast(where + clashNote,
      stackedLayout() || away ? { label: "시간표 보기", onClick: jumpToTimetable } : undefined);
  }
}
// timetable entries whose timed meetings overlap c's
function clashingEntries(c) {
  const key = classKey(c), mine = timedMeetings(c);
  if (!mine.length) return [];
  return timetable.filter((x) => !x.removed && classKey(x) !== key &&
    timedMeetings(x).some((m) => mine.some((q) => q.day === m.day && q.a < m.b && m.a < q.b)));
}
function currentPage() { return $(".page.active")?.dataset.page || "timetable"; }
// narrow screens stack the timetable under the search panel (styles: max-width 1040px)
function stackedLayout() { return window.matchMedia?.("(max-width: 1040px)").matches; }
let _searchScrollY = null;
function jumpToTimetable() {
  if (currentPage() !== "timetable") {     // from 강의탐색 / 인원 추이: switch tabs first
    const reveal = () => requestAnimationFrame(() => {
      if (!stackedLayout()) return;
      _searchScrollY = 0;
      updateJumpButtons();
      $(".panel.timetable")?.scrollIntoView({ block: "start" });
      $("#activeName")?.focus({ preventScroll: true });
    });
    if (location.hash) history.pushState(null, "", location.pathname + location.search);
    route();
    reveal();
    return;
  }
  _searchScrollY = window.scrollY;
  updateJumpButtons();        // show '검색으로 돌아가기' first: scroll anchoring would push it off-screen
  $(".panel.timetable")?.scrollIntoView({ block: "start" });
  $("#activeName")?.focus({ preventScroll: true });
}
function backToSearch() {
  window.scrollTo(0, _searchScrollY ?? 0);
  _searchScrollY = null;
  $("#name")?.focus({ preventScroll: true });
  updateJumpButtons();
}
// '내 시간표 보기' floats while the search panel is on screen; '검색으로 돌아가기' sits
// at the top of the timetable after a jump
function updateJumpButtons() {
  const show = $("#showTimetable"), back = $("#backToSearch");
  if (!show || !back) return;
  const narrow = stackedLayout(), tt = $(".panel.timetable");
  const ttVisible = tt && tt.getBoundingClientRect().top < window.innerHeight * 0.6;
  show.hidden = !narrow || ttVisible || !timetable.length || !!detailClass;
  back.hidden = !narrow || _searchScrollY == null;
}

// a manual entry isn't in the catalog; give it a unique key and the manual flag
// so reconcileTT leaves it alone (won't flag it cancelled).
function addManual(e) {
  if (e) e.preventDefault();
  const name = $("#mName").value.trim();
  if (!name) return;
  const di = $("#mDay").value, st = $("#mStart").value, en = $("#mEnd").value;
  const error = $("#manualError");
  error.textContent = "";
  if ((di !== "" || st || en) && !(di !== "" && st && en)) {
    error.textContent = "요일·시작·종료를 모두 입력하거나 모두 비워 시간미정으로 추가하세요.";
    return;                                   // the form keeps what was typed
  }
  if (st && en <= st) {
    error.textContent = "종료 시간은 시작 시간보다 늦어야 합니다.";
    $("#mEnd").focus();
    return;
  }
  const slots = (di !== "" && st && en)
    ? [{ day_index: Number(di), period: Math.max(0, +st.slice(0, 2) - 8),
         start_time: st, end_time: en }]
    : [];
  const cr = $("#mCredits").value.trim();
  addToTT({
    year: "", term: "MANUAL", sbjt_cd: "M" + Date.now().toString(36),
    lt_no: String(Math.floor(Math.random() * 1e6)), name,
    professor: $("#mProf").value.trim(),
    credits: cr === "" ? null : Number(cr), slots, manual: true,
  });
  $("#manualForm").reset();
  $("#manualForm").classList.add("hidden");
  $("#ttAddManual").setAttribute("aria-expanded", "false");
}
function removeFromTT(c) {
  pushUndo();
  timetable = timetable.filter((x) => classKey(x) !== classKey(c));
  _commitTT();
}
async function clearTT() {
  if (!timetable.length) return;
  if (!await askConfirm("이 시간표를 비울까요?", "비우기")) return;
  pushUndo();
  timetable = [];
  _commitTT();
}
const refreshCardStates = _rafCoalesce(refreshCardStatesNow);
function refreshCardStatesNow() {
  // re-rendering rebuilds the list; keep the user where they were (찜/담기 on the
  // 41st card must not jump back to the top)
  const ul = $("#results");
  const top = ul ? ul.scrollTop : 0, pageY = window.scrollY;
  if (lastResults.length) renderResults(lastResults);
  if (ul) ul.scrollTop = top;
  if (window.scrollY !== pageY) window.scrollTo(window.scrollX, pageY);
  renderWishlist();
}

// ---------- wishlist (bookmarked courses, separate from any sheet) ----------
function _loadWishlist() { return _storeReadEntries(WISHLIST_KEY, "wishlist"); }
function saveWishlist() { _storeWrite(WISHLIST_KEY, wishlist); _emitAccountChange(); }
function inWish(c) { const k = classKey(c); return wishlist.some((x) => classKey(x) === k); }
function toggleWish(c) {
  const k = classKey(c);
  if (inWish(c)) wishlist = wishlist.filter((x) => classKey(x) !== k);
  else wishlist.push(entryFrom(c));
  saveWishlist(); renderWishlist(); refreshCardStates();
}
function renderWishlist() {
  const cnt = $("#wishCount"); if (cnt) cnt.textContent = String(wishlist.length);
  const panel = $("#wishPanel"); if (!panel || panel.classList.contains("hidden")) return;
  if (!wishlist.length) {
    panel.replaceChildren(el("div", { className: "wish-empty" }, "찜한 강좌가 없습니다. 검색 결과에서 찜 버튼을 눌러 저장하세요."));
    return;
  }
  const inTT = new Set(timetable.map(classKey));
  const bar0 = el("div", { className: "wish-actions" },
    el("button", { type: "button", className: "wish-mini icon-label", onclick: () => watchWishlist(),
      title: "찜한 강좌에 여석이 생기면 알려 드립니다 (사이트가 열려 있는 동안)" },
      icon("bell", "is-sm"), "찜한 강좌 모두 여석 알림"));
  panel.replaceChildren(bar0, ...wishlist.map((c) => {
    const added = inTT.has(classKey(c));
    const bar = el("span", { className: "wbar" }); bar.style.background = colorFor(c);
    return el("div", { className: "wish-item" }, bar,
      el("div", { className: "wbody" },
        el("div", { className: "wname" }, c.name),
        el("div", { className: "wmeta" }, `${c.year ? `${c.year} ${shortTermLabel(c.term)} · ` : ""}`
          + `${c.lt_no ? c.lt_no + "분반 · " : ""}${c.professor || "교수 미정"} · ${c.credits ?? "?"}학점 · `
          + `${slotSummary(c.slots).join(", ") || "시간미정"}`)),
      el("button", { className: "wadd" + (added ? " added" : ""), disabled: added,
        title: added ? "이미 추가됨" : "시간표에 추가",
        "aria-label": added ? "이미 추가됨" : `${c.name} 시간표에 추가`,
        onclick: () => addToTT(c) }, added ? icon("check", "is-sm") : "담기"),
      el("button", { className: "wdel", title: "찜 해제", "aria-label": `${c.name} 찜 해제`,
        onclick: () => toggleWish(c) }, icon("close", "is-sm")));
  }));
}
function toggleWishPanel(force) {
  const p = $("#wishPanel"); if (!p) return;
  const open = typeof force === "boolean" ? force : p.classList.contains("hidden");
  p.classList.toggle("hidden", !open);
  $("#wishPane")?.classList.toggle("hidden", !open);
  $("#resultsPane")?.classList.toggle("hidden", open);
  $(".search-exports").hidden = open;
  $("#wishToggle")?.classList.toggle("on", open);
  $("#wishToggle")?.setAttribute("aria-selected", String(open));
  $("#resultsTab")?.classList.toggle("on", !open);
  $("#resultsTab")?.setAttribute("aria-selected", String(!open));
  if (open) renderWishlist();
}

// ---------- undo / redo (per active sheet, in-memory) ----------
function _snapTT() { return JSON.stringify(timetable); }
function pushUndo() {
  const id = activeId();
  (_undo[id] || (_undo[id] = [])).push(_snapTT());
  if (_undo[id].length > 100) _undo[id].shift();
  _redo[id] = [];
  updateUndoButtons();
}
function _applySnapshot(json) {
  let parsed;
  try { parsed = JSON.parse(json); }
  catch { console.warn("undo snapshot is not valid JSON — ignored"); return; }
  if (!Array.isArray(parsed)) { console.warn("undo snapshot is not an array — ignored"); return; }
  timetable = _validateStoredEntries(parsed, "undo snapshot");
  liveSheets.set(activeId(), timetable);
  _commitTT();
  updateUndoButtons();
}
function _stepHistory(from, to) {
  const id = activeId(), st = from[id];
  if (!st || !st.length) return;
  (to[id] || (to[id] = [])).push(_snapTT());
  _applySnapshot(st.pop());
}
function undo() { _stepHistory(_undo, _redo); }
function redo() { _stepHistory(_redo, _undo); }
function updateUndoButtons() {
  const id = activeId(), u = $("#undoBtn"), r = $("#redoBtn");
  if (u) u.disabled = !(_undo[id] && _undo[id].length);
  if (r) r.disabled = !(_redo[id] && _redo[id].length);
}

// signature of a class's meeting times, for detecting catalog changes
function slotSig(slots) {
  return (slots || []).map((s) => `${s.day_index}-${s.start_time}`).sort().join("|");
}

// per-sheet change summary from the last reconcile: id -> {chg:[names], rm:[names], sig}
let _sheetChanges = {};
function _nm(c) { return c.name || c.sbjt_cd || "(이름 없음)"; }
function _changeSig(chg, rm) { return "c:" + [...chg].sort().join("§") + ";r:" + [...rm].sort().join("§"); }
// flag one sheet's classes against the latest catalog `cur` (Map keyed by classKey).
// Mutates in place; returns {changed, chg, rm} where chg/rm are the CURRENT flagged names.
function _reconcileClasses(classes, cur) {
  let changed = false;
  for (const c of classes) {
    if (c.manual) continue;               // manual entries aren't in the catalog
    const now = cur.get(classKey(c));
    if (!now) { if (!c.removed) { c.removed = true; changed = true; } continue; }
    if (c.removed) { delete c.removed; changed = true; }
    if (slotSig(c.slots) !== slotSig(now.slots)) { c.slots = now.slots; c.timeChanged = true; changed = true; }
    else if (c.timeChanged) { delete c.timeChanged; changed = true; }
  }
  return { changed, chg: classes.filter((c) => c.timeChanged).map(_nm), rm: classes.filter((c) => c.removed).map(_nm) };
}
// seed the active sheet's summary from already-stored flags so the banner shows instantly
// on load, before the async catalog reconcile resolves.
function _seedActiveChanges() {
  const chg = timetable.filter((c) => c.timeChanged).map(_nm);
  const rm = timetable.filter((c) => c.removed).map(_nm);
  if (chg.length || rm.length) _sheetChanges[activeId()] = { chg, rm, sig: _changeSig(chg, rm) };
  else delete _sheetChanges[activeId()];
}
// reconcile EVERY sheet AND the wishlist against the latest catalog in one pass: one
// catalog scan (lookupLocal is term-batched) + reading each sheet from storage (no LRU
// churn). Best-effort (skips silently if offline).
async function reconcileAll() {
  const ids = meta.ids.slice();
  const aid = activeId();
  const lists = ids.map((id) => (id === aid ? timetable : (liveSheets.get(id) || _readSheet(id))));
  const keys = [];
  for (const list of [...lists, wishlist])   // wishlist shares the same staleness gap
    for (const c of list) if (!c.manual) keys.push([c.year, c.term, c.sbjt_cd, c.lt_no]);
  if (!keys.length) { _sheetChanges = {}; renderSheets(); renderTT(); return; }
  let cur;
  try { cur = new Map((await lookupLocal(keys)).map((c) => [classKey(c), c])); }
  catch { return; }                       // offline: keep saved copies + existing flags
  // a term file that failed to load must not mark its saved classes as cancelled
  if (catalogUnavailable(keys.map(([y, t]) => `${y}|${t}`))) return;
  const liveIds = new Set(meta.ids);
  const curActiveId = activeId();
  const next = {};
  ids.forEach((id) => {
    if (!liveIds.has(id)) return;         // sheet was deleted while awaiting lookup
    const targetList = id === curActiveId ? timetable : (liveSheets.get(id) || _readSheet(id));
    const { changed, chg, rm } = _reconcileClasses(targetList, cur);
    if (chg.length || rm.length) next[id] = { chg, rm, sig: _changeSig(chg, rm) };
    if (changed) {
      if (id === curActiveId) saveTT();
      else {
        if (liveSheets.has(id)) liveSheets.set(id, targetList);
        _writeSheet(id, targetList);
      }
    }
  });
  _sheetChanges = next;
  if (_reconcileClasses(wishlist, cur).changed) saveWishlist();  // refreshCardStates re-renders it
  renderSheets(); renderTT(); refreshCardStates();
}

// "label N: a, b, 외 K개" chip for one change category
function _chipList(label, names, cls) {
  if (!names.length) return null;
  const cap = 4, shown = names.slice(0, cap).join(", ");
  const extra = names.length > cap ? ` 외 ${names.length - cap}개` : "";
  return el("span", { className: "chg-item " + cls },
    el("b", {}, `${label} ${names.length}`),
    el("span", { className: "chg-names" }, ` ${shown}${extra}`));
}
// itemized + dismissible change banner. Active sheet's changes show until "확인"ed
// (remembered by signature, so only NEW changes re-surface); other changed sheets get
// a jump link.
function renderChangeNotice() {
  const notice = $("#ttNotice"); if (!notice) return;
  const aid = activeId();
  const mine = _sheetChanges[aid];
  const dismissed = mine && (meta.seen || {})[aid] === mine.sig;
  const others = meta.ids.filter((id) => id !== aid && _sheetChanges[id]);
  if ((!mine || dismissed) && !others.length) { notice.replaceChildren(); notice.classList.add("hidden"); return; }
  const kids = [];
  if (mine && !dismissed) {
    const items = [_chipList("시간 변경", mine.chg, "is-chg"), _chipList("폐강", mine.rm, "is-rm")].filter(Boolean);
    kids.push(el("span", { className: "chg-lead" }, "변경된 강좌:"), ...items,
      el("button", { type: "button", className: "chg-dismiss", title: "확인",
        onclick: () => { (meta.seen ||= {})[aid] = mine.sig; _saveMeta(); renderTT(); } }, "확인", icon("close", "is-sm")));
  }
  if (others.length) {
    const n = others.reduce((s, id) => s + _sheetChanges[id].chg.length + _sheetChanges[id].rm.length, 0);
    kids.push(el("button", { type: "button", className: "chg-others", title: "변경된 다른 시간표로 이동",
      onclick: () => {
        const targetId = others[0];
        if (meta.sems[targetId] && meta.sems[targetId] !== meta.cur) switchSemester(meta.sems[targetId]);
        switchSheet(meta.ids.indexOf(targetId));
      } }, `다른 시간표 ${others.length}개에 변경 ${n}건`, icon("arrowRight", "is-sm")));
  }
  notice.replaceChildren(...kids);
  notice.classList.remove("hidden");
}

// hover a search result -> show it immediately as a ghost preview on the grid
function startHoverPreview(c) {
  if (hoverPreview === c) return;
  hoverPreview = c; renderTT();
}
function cancelHoverPreview() {
  if (hoverPreview) { hoverPreview = null; renderTT(); }
}

// ---------- course detail drawer ----------
let detailClass = null;
let _detailReturnFocus = null, _detailReturnKey = null;
function detailFocusables(drawer) {
  return [...drawer.querySelectorAll("button, a[href], input, select, textarea, [tabindex]")]
    .filter((node) => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length);
}
async function openDetail(c) {
  if (!detailClass) {
    // a history entry for the open drawer, so the back button closes it instead of
    // leaving the site (a #class/... link already has its own entry)
    if (parseHash().route !== "class" && !history.state?.cpDetail)
      history.pushState({ cpDetail: true }, "", location.href);
    _detailReturnFocus = document.activeElement;
    // results re-render on 담기/찜, so remember the card by key, not just the node
    _detailReturnKey = _detailReturnFocus?.closest?.("[data-class-key]")?.dataset.classKey || null;
  }
  let full = c;
  // a timetable entry is a trimmed snapshot — pull the full catalog row for the
  // detail fields (seats, grade, classification) if they're missing.
  if (c.department === undefined && c.term !== "MANUAL") {
    try {
      const found = (await lookupLocal([[c.year, c.term, c.sbjt_cd, c.lt_no]]))[0];
      if (found) full = found;
    } catch { /* offline: render whatever we have */ }
  }
  detailClass = full;
  const sylState = _syllabusState.get(`${full.year}_${full.term}`);
  if (sylState?.status === "fail") _syllabusState.delete(`${full.year}_${full.term}`);   // retry
  renderDetail();
  $("#detailOverlay").classList.remove("hidden");
  const drawer = $("#detailDrawer");
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-modal", "true");
  drawer.setAttribute("aria-labelledby", "detailTitle");
  drawer.classList.remove("hidden");
  document.body.classList.add("detail-open");  // floating button / toast keep off the drawer
  updateJumpButtons();
  drawer.onkeydown = (event) => {             // keep Tab inside the dialog
    if (event.key !== "Tab") return;
    const nodes = detailFocusables(drawer);
    const first = nodes[0], last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  drawer.querySelector(".d-close")?.focus();
}
function closeDetail(resetHash = true) {
  if (resetHash && parseHash().route === "class")
    history.replaceState(null, "", location.pathname + location.search);
  if (resetHash && history.state?.cpDetail && detailClass) history.back();   // drop the drawer's entry
  const wasOpen = !!detailClass;
  detailClass = null;
  $("#detailOverlay").classList.add("hidden");
  $("#detailDrawer").classList.add("hidden");
  $("#detailDrawer").replaceChildren();
  document.body.classList.remove("detail-open");
  updateJumpButtons();
  const opener = _detailReturnFocus, key = _detailReturnKey;
  const restore = () => {
    const target = opener?.isConnected ? opener
      : [...document.querySelectorAll("#results [data-class-key]")]
        .find((node) => node.dataset.classKey === key) || null;   // the card itself is focusable
    target?.focus({ preventScroll: true });
  };
  if (wasOpen) {
    restore();
    // a 담기 inside the drawer queues a results repaint for the next frame
    requestAnimationFrame(() => { if (!detailClass && document.activeElement === document.body) restore(); });
  }
  _detailReturnFocus = null; _detailReturnKey = null;
}
// ---------- syllabus attachments (drawer group) ----------
const SYLLABUS_DL = "https://shine.snu.ac.kr/com/download/noflt/downloadWebFile.action";
const _syllabusCache = new Map();   // "year_term" -> Promise<file|null>, one per term
const _syllabusState = new Map();   // "year_term" -> {status:"ok", file} | {status:"fail"}, read at render
// Per-term file written by the scraper; a 404 means the term was never collected (null).
// Settles into _syllabusState, then re-renders only if the drawer still shows that term.
function loadSyllabus(year, term) {
  const k = `${year}_${term}`;
  if (!_syllabusCache.has(k)) {
    const settle = (st) => {
      _syllabusState.set(k, st);
      if (st.status === "fail") _syllabusCache.delete(k);   // not cached: the next open fetches again
      if (detailClass && detailClass.year === year && detailClass.term === term) refreshSyllabus();
    };
    _syllabusCache.set(k, fetch(`data/syllabus/${k}.json`).then((r) => {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`syllabus HTTP ${r.status}`);
      return r.json();
    }).then((file) => { settle({ status: "ok", file }); return file; },
            (e) => { settle({ status: "fail" }); throw e; }));
    _syllabusCache.get(k).catch(() => {});
  }
  return _syllabusCache.get(k);
}
// Swap only the group in place so focus and scroll in the open drawer survive.
function refreshSyllabus() {
  try {
    const old = $("#detailDrawer .d-syl");
    if (old && detailClass) old.replaceWith(syllabusBlock(detailClass));
  } catch (e) {
    console.error("syllabus group refresh failed", e);
  }
}
function syllabusBlock(c) {
  const state = _syllabusState.get(`${c.year}_${c.term}`);
  if (!state) loadSyllabus(c.year, c.term);
  const entry = state?.status === "ok" ? state.file?.classes?.[`${c.sbjt_cd}|${c.lt_no}`] : undefined;
  const cell = (lang) => {
    if (!state) return "불러오는 중";
    if (state.status === "fail") return "불러오지 못함";
    if (!entry) return "미수집";
    const files = entry[lang];
    if (!Array.isArray(files) || !files.length) return "-";
    const box = el("span", { className: "v" });
    for (const item of files) {
      if (!Array.isArray(item) || item.length < 3) continue;
      const [name, no, deta] = item;
      if (typeof name !== "string" || !name || no == null || no === "" || deta == null || deta === "") continue;   // malformed entry
      box.append(el("a", { href: `${SYLLABUS_DL}?cscLocale=ko_KR&attcFileNo=${encodeURIComponent(no)}`
        + `&attcFileDetaNo=${encodeURIComponent(deta)}` }, name));
    }
    if (!box.firstChild) return "-";
    return box;
  };
  const row = (label, v) => el("div", { className: "d-row" }, el("span", {}, label),
    v.nodeType ? v : el("span", { className: "v" }, v));
  const rows = el("div", { className: "d-rows" });
  const proxy = window.SYLLABUS_PROXY;
  if (typeof proxy === "string" && proxy) {
    const q = new URLSearchParams({ openSchyy: c.year, openShtmFg: c.shtm_fg,
      openDetaShtmFg: c.deta_shtm_fg, sbjtCd: c.sbjt_cd, ltNo: c.lt_no,
      sbjtSubhCd: c.subh_cd || "000" });
    rows.append(row("원본", el("span", { className: "v" }, el("a", {
      href: `${proxy}/sugang/cc/cc103.action?${q.toString().replace(/\+/g, "%20")}`,
      target: "_blank", rel: "noopener" }, "수강신청 사이트에서 보기 ↗"))));
  }
  rows.append(row("국문", cell("ko")), row("영문", cell("en")));
  return el("div", { className: "d-syl" }, el("div", { className: "d-section" }, "강의계획서"), rows);
}

function renderDetail() {
  const c = detailClass; if (!c) return;
  const drawer = $("#detailDrawer");
  // re-rendering (after 담기/빼기) must not drop keyboard focus out of the dialog
  const nodes = drawer.contains(document.activeElement) ? detailFocusables(drawer) : [];
  const focusAt = nodes.indexOf(document.activeElement);
  queueMicrotask(() => {
    if (focusAt < 0 || !detailClass) return;
    const again = detailFocusables(drawer);
    again[Math.min(focusAt, again.length - 1)]?.focus({ preventScroll: true });
  });
  drawer.replaceChildren();
  const added = timetable.some((x) => classKey(x) === classKey(c));
  const conflict = !added && overlapsBusy(c, timetableBusy());

  const bar = el("span", { className: "d-bar" }); bar.style.background = colorFor(c);
  const head = el("div", { className: "d-head" },
    el("div", { className: "d-head-row" },
      el("div", { className: "d-title" }, bar, el("h3", { id: "detailTitle" }, c.name)),
      el("button", { className: "d-close", title: "닫기", "aria-label": "닫기",
        onclick: () => closeDetail() }, icon("close"))),
    el("div", { className: "d-sub" }, `${c.professor || "미정"} · ${c.department || "-"}`));

  const body = el("div", { className: "d-body" });
  if (conflict) body.append(el("div", { className: "d-conflict" }, "이미 담은 강좌와 시간이 겹칩니다."));

  const grid = el("div", { className: "d-grid" });
  const kv = (k, v) => grid.append(el("span", { className: "k" }, k),
    v && v.nodeType ? v : el("span", {}, String(v)));
  kv("학기", `${c.year || ""} ${shortTermLabel(c.term)}`.trim() || "-");
  kv("학점", `${c.credits ?? "?"}학점`);
  kv("학년", gradeLabel(String(c.grade ?? "")) || "-");
  const cls = c.classification || [];
  kv("구분", cls.length
    ? el("div", { className: "d-chips" }, ...cls.map((x) => el("span", { className: "d-chip" }, x)))
    : "-");
  kv("코드", c.term !== "MANUAL" && c.sbjt_cd
    ? el("span", {}, `${c.sbjt_cd}(${c.lt_no || ""}) `,
        el("a", { className: "d-hist", href: "#code/" + encodeURIComponent(c.sbjt_cd),
          onclick: () => closeDetail(false) }, "개설 이력"))
    : `${c.sbjt_cd || ""}(${c.lt_no || ""})`);
  if (c.room) kv("강의실", el("span", {}, roomLinks(c.room)));
  if (c.grading)
    kv("평가방식", c.grading + (c.grading_switch === "Y" ? " · 전환가능" : ""));
  body.append(grid);

  const seats = [];
  if (c.quota != null) seats.push(["정원", c.quota]);
  if (c.quota_returning != null) {
    seats.push(["재학생정원", c.quota_returning]);
    if (c.quota != null) seats.push(["신입생정원", c.quota - c.quota_returning]);
  }
  if (!precount(c)) {
    if (c.applied != null) seats.push(["신청", c.applied]);
    if (c.enrolled != null) seats.push(["수강", c.enrolled]);
  }
  body.append(el("div", { className: "d-section" }, "정원"));
  const seatRows = el("div", { className: "d-rows" });
  (seats.length ? seats : [["정원", "-"]]).forEach(([k, v]) =>
    seatRows.append(el("div", { className: "d-row" },
      el("span", {}, k), el("span", { className: "v" }, String(v)))));
  body.append(seatRows);
  if (c.term !== "MANUAL" && c.sbjt_cd) {
    const key = `${c.sbjt_cd}(${c.lt_no})`;
    const meta = _dataIndex?.terms.find((t) => t.year === c.year && t.term === c.term);
    const links = el("div", { className: "d-links" });
    if (meta?.trend) {
      links.append(el("a", {
        className: "d-link", href: trendHash(c.year, c.term, key),
        onclick: () => closeDetail(false) }, "인원 추이 보기"));
      const seats = c.quota != null && c.applied != null ? c.quota - c.applied : null;
      links.append(watchButton({ year: c.year, term: c.term, key,
        label: `${c.name}${c.professor ? " · " + c.professor : ""}`, seats }, "d-link"));
    }
    links.append(el("button", { type: "button", className: "d-link",
      onclick: (e) => copyLink(shareUrl(classHash(c.year, c.term, key)), e.currentTarget) },
      "링크 복사"));
    body.append(links);
  }

  const lines = [];
  for (const s of (c.slots || [])) {
    if (s.day_index == null || !s.start_time) continue;
    lines.push([DAYS[s.day_index], `${s.start_time}~${s.end_time || ""}`]);
  }
  body.append(el("div", { className: "d-section" }, "수업 시간"));
  const slotRows = el("div", { className: "d-rows" });
  (lines.length ? lines : [["—", "시간미정"]]).forEach(([d, t]) =>
    slotRows.append(el("div", { className: "d-slot" },
      el("span", { className: "day" }, d), el("span", { className: "time" }, t))));
  body.append(slotRows);

  if (c.term !== "MANUAL" && c.sbjt_cd) body.append(syllabusBlock(c));


  const foot = el("div", { className: "d-foot" },
    el("button", {
      className: "d-toggle" + (added ? " remove" : ""),
      textContent: added ? "시간표에서 빼기"
        : (!c.manual && c.year && semKey(c) !== meta.cur ? `${semLabel(semKey(c))} 시간표에 담기` : "이 시간표에 담기"),
      onclick: () => { added ? removeFromTT(c) : addToTT(c); },   // renderDetail re-runs via the mutators
    }));

  drawer.append(head, body, foot);
}

const renderTT = _rafCoalesce(renderTTNow);
// The proportional week grid (time gutter, hour/half-hour lines, packed class
// blocks). Shared by the timetable and the room schedule; the caller decides
// the meetings, the time range, and what else a block or column carries.
function paintWeekGrid(meetings, { dayN, startMin, endMin, conflicts = true,
                                    decorate = null, column = null } = {}) {
  const H = (endMin - startMin) / 60 * HOUR_PX;
  const y = (min) => (min - startMin) / 60 * HOUR_PX;
  const cols = `var(--hour-width, 48px) repeat(${dayN}, minmax(0, 1fr))`;
  const head = el("div", { className: "ttx-head" });
  head.style.gridTemplateColumns = cols;
  head.append(el("div", {}));
  for (let d = 0; d < dayN; d++)
    head.append(el("div", { className: "ttx-hd" }, DAYS[d],
      el("span", { className: "en" }, DAY_EN[d].toUpperCase())));
  const ttx = el("div", { className: "ttx" });
  ttx.style.gridTemplateColumns = cols;
  const gutter = el("div", { className: "ttx-gutter" });
  gutter.style.height = H + "px";
  for (let m = startMin; m <= endMin; m += 60) {
    const lab = el("div", { className: "ttx-hour" }, hhmm(m));
    lab.style.top = y(m) + "px";
    gutter.append(lab);
  }
  ttx.append(gutter);
  // Pack each day first and flag every class that has a clashing meeting, so all
  // of that lecture's boxes get outlined — even the non-overlapping ones on other
  // days/periods — making the conflicting lecture obvious across the whole grid.
  const packedByDay = [];
  const conflictKeys = new Set();
  for (let d = 0; d < dayN; d++) {
    const dayMeetings = meetings.filter((x) => x.day === d);
    const packed = packDay(dayMeetings);
    packedByDay.push(packed);
    if (conflicts) {
      const activePacked = packDay(dayMeetings.filter((x) => !x.c.removed));
      for (const m of activePacked) if (m.lanes > 1) conflictKeys.add(classKey(m.c));
    }
  }
  const hourCount = (endMin - startMin) / 60;
  const blocksByKey = new Map();
  for (let d = 0; d < dayN; d++) {
    const col = el("div", { className: "ttx-col" });
    col.style.height = H + "px";
    for (let i = 1; i < hourCount; i++) {   // hour gridlines
      const line = el("div", { className: "ttx-line" });
      line.style.top = (i * HOUR_PX) + "px";
      col.append(line);
    }
    for (let i = 0; i < hourCount; i++) {   // half-hour gridlines (dashed, fainter)
      const half = el("div", { className: "ttx-line half" });
      half.style.top = (i * HOUR_PX + HOUR_PX / 2) + "px";
      col.append(half);
    }
    for (const m of packedByDay[d]) {
      const c = m.c, ck = classKey(c), conflict = conflictKeys.has(ck);
      const h = Math.max(20, (m.b - m.a) / 60 * HOUR_PX - 2);
      const b = el("div", {
        className: "ttx-block" + (conflict ? " conflict" : "")
          + (c.timeChanged ? " changed" : "") + (c.removed ? " removed" : ""),
        title: `${c.name}\n${c.professor || "미정"} · ${c.sbjt_cd}(${c.lt_no})`
          + `\n${hhmm(m.a)}~${hhmm(m.b)}`
          + (c.timeChanged ? "\n시간 변경됨" : "")
          + (c.removed ? "\n폐강/삭제됨" : ""),
      });
      const ci = colorIndexFor(c);
      b.dataset.courseIndex = String(ci);
      b.dataset.courseKey = ck;
      b.style.setProperty("--course", PALETTE[ci]);
      b.style.setProperty("--course-bg", `var(--course-${ci}-bg)`);
      if (!blocksByKey.has(ck)) blocksByKey.set(ck, []);
      blocksByKey.get(ck).push(b);
      b.style.top = (y(m.a) + 1) + "px";
      b.style.height = h + "px";
      // phones: side-by-side lanes would be ~26px wide; stack full width instead
      const stack = conflicts && m.lanes > 1 && narrowGrid();
      b.style.left = stack ? "1px" : `calc(${m.lane / m.lanes * 100}% + 1px)`;
      b.style.width = stack ? "calc(100% - 2px)" : `calc(${100 / m.lanes}% - 2px)`;
      if (stack) b.style.zIndex = String(2 + m.lane);
      if (stack) b.append(el("span", { className: "b-clash" }, `겹침 ${m.lanes}`));
      b.append(el("div", { className: "b-name" }, c.name));
      if (h > 34) b.append(el("small", {}, `${hhmm(m.a)}~${hhmm(m.b)}`));
      if (h > 52 && c.professor) b.append(el("small", { className: "ttx-prof" }, c.professor));
      if (decorate) decorate(b, m, h);
      b.addEventListener("click", () => {             // open the detail drawer
        if (!(conflicts && m.lanes > 1 && narrowGrid())) return openDetail(c);
        // stacked: list every class meeting at this time on this day
        const same = packedByDay[d].filter((o) => o.a < m.b && m.a < o.b);
        showToast(`${DAYS[d]} ${hhmm(m.a)}~${hhmm(m.b)} 겹침`, same.map((o) => ({
          label: o.c.name, onClick: () => openDetail(o.c) })), { sticky: true });
      });
      activatable(b, `${c.name} ${DAYS[d]} ${hhmm(m.a)}~${hhmm(m.b)}`);
      col.append(b);
    }
    if (column) column(d, col, y);
    ttx.append(col);
  }
  // Sync hover and focus highlights across every time-slot block of the same course.
  let hoveredKey = null, focusedKey = null;
  const setKeyClass = (key, cls, on) => {
    if (!key) return;
    for (const n of blocksByKey.get(key) || []) n.classList.toggle(cls, on);
  };
  const blockOf = (target) => target?.closest?.(".ttx-block:not(.preview)");
  ttx.addEventListener("pointerover", (e) => {
    const k = blockOf(e.target)?.dataset.courseKey || null;
    if (k === hoveredKey) return;
    setKeyClass(hoveredKey, "is-hover", false);
    hoveredKey = k;
    setKeyClass(hoveredKey, "is-hover", true);
  });
  ttx.addEventListener("pointerleave", () => {
    setKeyClass(hoveredKey, "is-hover", false);
    hoveredKey = null;
  });
  ttx.addEventListener("focusin", (e) => {
    const k = blockOf(e.target)?.dataset.courseKey || null;
    if (k === focusedKey) return;
    setKeyClass(focusedKey, "is-focus", false);
    focusedKey = k;
    setKeyClass(focusedKey, "is-focus", true);
  });
  ttx.addEventListener("focusout", (e) => {
    const nextK = blockOf(e.relatedTarget)?.dataset.courseKey || null;
    if (nextK === focusedKey) return;
    setKeyClass(focusedKey, "is-focus", false);
    focusedKey = nextK;
    setKeyClass(focusedKey, "is-focus", true);
  });
  return { head, ttx };
}

function narrowGrid() { return window.matchMedia?.("(max-width: 760px)").matches; }
function renderTTNow() {
  const grid = $("#ttGrid"); grid.replaceChildren();
  // credits are stored as plain numbers, so the total is a direct sum (null/removed = 0)
  const creditSum = timetable.reduce((s, c) => s + (c.removed ? 0 : (Number(c.credits) || 0)), 0);
  $("#creditSum").textContent = `총 ${creditSum}학점`;
  $("#clearTT").disabled = !timetable.length;

  renderChangeNotice();

  // collect exact meetings (start/end) + time-less classes
  const meetings = [];
  const tba = [];
  let minS = 24 * 60, maxE = 0, maxDay = 4;   // default Mon–Fri; expand if a class lands later
  for (const c of timetable) {
    const ms = timedMeetings(c);
    if (!ms.length) { tba.push(c); continue; }
    for (const { day, a, b } of ms) {
      if (b <= a) continue;
      meetings.push({ c, day, a, b });
      minS = Math.min(minS, a); maxE = Math.max(maxE, b); maxDay = Math.max(maxDay, day);
    }
  }
  // hovered search result -> ghost preview meetings (NOT part of the timetable)
  const preview = [];
  if (hoverPreview && !timetable.some((x) => classKey(x) === classKey(hoverPreview))) {
    for (const { day, a, b } of timedMeetings(hoverPreview)) {
      if (b <= a) continue;
      preview.push({ day, a, b });
      minS = Math.min(minS, a); maxE = Math.max(maxE, b); maxDay = Math.max(maxDay, day);
    }
  }
  const hasAny = meetings.length || preview.length;
  const dayN = maxDay + 1;
  const startMin = hasAny ? Math.min(9 * 60, Math.floor(minS / 60) * 60) : 9 * 60;
  const endMin = hasAny ? Math.max(18 * 60, Math.ceil(maxE / 60) * 60) : 18 * 60;
  const { head, ttx } = paintWeekGrid(meetings, { dayN, startMin, endMin,
    column: (d, col, y) => {
      for (const m of preview.filter((x) => x.day === d)) {
        const clash = meetings.some((o) => !o.c.removed && o.day === d && o.a < m.b && m.a < o.b);
        const pb = el("div", { className: "ttx-block preview" + (clash ? " clash" : ""),
          title: `${hoverPreview.name} (미리보기)` }, clash ? "미리보기 · 겹침" : "미리보기");
        pb.style.top = (y(m.a) + 1) + "px";
        pb.style.height = Math.max(20, (m.b - m.a) / 60 * HOUR_PX - 2) + "px";
        pb.style.left = "1px"; pb.style.width = "calc(100% - 2px)";
        col.append(pb);
      }
    } });
  grid.append(head);


  // body wrapper hosts the empty-state overlay over the grid
  const bodyWrap = el("div", {}); bodyWrap.style.position = "relative";
  bodyWrap.append(ttx);
  if (!hasAny && !tba.length) {
    const noSheet = activeId() == null;
    const others = noSheet ? _otherSemesterSheets() : [];
    bodyWrap.append(el("div", { className: "tt-empty-overlay" },
      el("div", { className: "eo-t" },
        noSheet ? `${semLabel(meta.cur)} 시간표가 없습니다` : "시간표가 비어 있어요"),
      el("div", { className: "eo-s" }, noSheet
        ? "시간표는 학기별로 따로 저장됩니다. 강좌를 담으면 이 학기 시간표가 만들어집니다."
        : "검색 결과에서 담기를 눌러 강좌를 추가하세요."),
      ...(others.length ? [el("div", { className: "eo-others" },
        ...others.map(([k, n]) => el("button", { type: "button", className: "ghost",
          onclick: () => switchSemester(k) }, `${semLabel(k)} 시간표 ${n}개 보기`)))] : [])));
  }
  grid.append(bodyWrap);

  // time-less (TBA) classes — can't be placed on the grid
  const tbaBox = $("#ttTBA");
  if (tbaBox) {
    tbaBox.replaceChildren();
    if (tba.length) {
      tbaBox.append(el("div", { className: "tba-h" }, "시간 미정"));
      for (const c of tba) {
        const chip = el("span", {
          className: "tba-chip" + (c.removed ? " removed" : ""),
          title: `${c.professor || "미정"} · ${c.sbjt_cd}(${c.lt_no})`,
        }, c.name);
        chip.style.borderLeftColor = colorFor(c);
        chip.addEventListener("click", () => openDetail(c));
        activatable(chip, `${c.name} (시간미정) 상세 보기`);
        tbaBox.append(chip);
      }
    }
  }
  renderTTList();
}

// list of every added entry below the grid, each with a delete button — the
// deliberate way to remove a class (grid clicks intentionally don't delete).
function renderTTList() {
  const box = $("#ttList");
  if (!box) return;
  box.replaceChildren();
  if (!timetable.length) return;
  box.append(el("div", { className: "tt-list-h" }, `담은 강좌 ${timetable.length}`));
  const busy = timetableBusy();
  for (const c of timetable) {
    const times = slotSummary(c.slots);
    const meta = (c.manual ? "" : `${c.lt_no ? c.lt_no + "분반 · " : ""}${c.professor || "교수 미정"} · `)
      + (c.credits != null ? c.credits + "학점 · " : "")
      + (times.length ? times.join(", ") : "시간 미정")
      + (c.manual ? " · 직접추가" : "");
    const hasClash = !c.removed && overlapsBusy(c, busy);
    const metaEl = el("div", { className: "li-meta" }, meta);
    if (hasClash) metaEl.append(" · ", el("span", { className: "li-clash" }, icon("warning", "is-sm"), "시간 겹침"));
    const row = el("div", { className: "tt-li" + (c.removed ? " removed" : "") },
      el("span", { className: "li-dot" }),
      el("div", { className: "li-text", onclick: () => openDetail(c) },
        el("div", { className: "li-name" }, c.name),
        metaEl),
      el("button", {
        className: "li-del", title: "삭제", "aria-label": `${c.name} 삭제`,
        onclick: () => removeFromTT(c),
      }, icon("close", "is-sm")),
    );
    activatable(row.querySelector(".li-text"), `${c.name} 상세 보기`);
    row.querySelector(".li-dot").style.background = colorFor(c);
    box.append(row);
  }
}

// pack a day's meetings into lanes; overlapping ones go side-by-side
function packDay(ms) {
  ms.sort((a, b) => a.a - b.a || a.b - b.b);
  const out = [];
  let group = [], groupEnd = -1;
  const flush = (g) => {
    const laneEnd = [];
    for (const m of g) {
      let lane = laneEnd.findIndex((e) => e <= m.a);
      if (lane < 0) { lane = laneEnd.length; laneEnd.push(m.b); } else laneEnd[lane] = m.b;
      m.lane = lane;
    }
    for (const m of g) { m.lanes = laneEnd.length; out.push(m); }
  };
  for (const m of ms) {
    if (group.length && m.a >= groupEnd) { flush(group); group = []; groupEnd = -1; }
    group.push(m); groupEnd = Math.max(groupEnd, m.b);
  }
  flush(group);
  return out;
}

// ---------- admin refresh & 인원 추이 collection ----------
function _pollAdminTask({ statusKey, barSel, txtSel, btnSels, formatProgress, formatDone, onDone }) {
  const timer = setInterval(async () => {
    const s = await loadStatus();
    if (!s) return;
    const r = s[statusKey] || {};
    const p = r.progress || {};
    if (p.slot_total) {
      $(barSel).style.width = Math.round((p.slot_index / p.slot_total) * 100) + "%";
      $(txtSel).textContent = formatProgress(p);
    } else if (p.phase) {
      $(txtSel).textContent = `${p.phase}: ${p.label || p.term || ""}`;
    }
    if (!r.running) {
      clearInterval(timer);
      btnSels.forEach((sel) => { $(sel).disabled = false; });
      $(barSel).style.width = "100%";
      $(txtSel).textContent = r.error ? "실패: " + r.error : formatDone(r.result);
      if (onDone) onDone(r);
    }
  }, 1500);
  return timer;
}
const _refreshTaskCfg = {
  statusKey: "refresh", barSel: "#barFill", txtSel: "#progressTxt", btnSels: ["#refreshBtn"],
  formatProgress: (p) => `${p.label || p.term} · ${p.slot_index}/${p.slot_total} 셀 (${p.slot_label || ""}) · 강좌 ${p.classes_so_far ?? 0}`,
  formatDone: (res) => `완료 · 강좌 ${res?.classes ?? "?"} · 시간셀 ${res?.slots ?? "?"}`,
  onDone: (r) => { doSearch(); if (!r.error) { reconcileAll(); loadTimeStats(); } },
};
async function refreshDB() {
  const years = $("#years").value.split(",").map((s) => s.trim()).filter(Boolean);
  const termSel = $("#refreshTerm").value;
  const terms = termSel ? [termSel] : [];   // empty = all terms for the year(s)
  $("#refreshBtn").disabled = true;
  $("#refreshProgress").classList.remove("hidden");
  $("#progressTxt").textContent = "세션 생성 및 크롤링 시작…";
  try {
    await api("/api/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ years, terms }),
    });
  } catch { /* 409 handled below by polling */ }
  _pollAdminTask(_refreshTaskCfg);
}
async function runCounts(force, confirm = false) {
  const years = $("#cntYears").value.split(",").map((s) => s.trim()).filter(Boolean);
  const tv = $("#cntTerm").value;
  const terms = tv ? [tv] : [];
  $("#cntBtn").disabled = $("#cntForceBtn").disabled = true;
  $("#cntProgress").classList.remove("hidden");
  $("#cntTxt").textContent = "수집 시작…";
  let res = {};
  try {
    res = await api("/api/refresh-counts", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ years, terms, force, confirm }),
    });
  } catch { /* 409 etc handled by polling */ }
  if (res && res.needs_confirm) {   // forced re-collect of a 마감 term — ask (default N)
    $("#cntBtn").disabled = $("#cntForceBtn").disabled = false;
    $("#cntProgress").classList.add("hidden");
    const list = (res.closed || []).map((c) => c.join("/")).join(", ");
    if (window.confirm(`이미 마감된 학기: ${list}\n다시 강제 수집할까요? (기본: 아니오)`)) {
      return runCounts(force, true);
    }
    return;
  }
  _pollAdminTask({
    statusKey: "counts_refresh", barSel: "#cntBar", txtSel: "#cntTxt",
    btnSels: ["#cntBtn", "#cntForceBtn"],
    formatProgress: (p) => `${p.label || p.term} · ${p.slot_index}/${p.slot_total}`,
    formatDone: (r) => `완료 · 갱신 ${r?.updated ?? "?"} · 샘플 ${r?.samples ?? "?"}`,
  });
}

// ---------- export / import ----------
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadJson(obj, filename) {
  downloadBlob(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }), filename);
}

// Export/import carry only the *connection* to a class (year|term|sbjt_cd|lt_no), never a
// frozen copy of its data. Re-importing rebuilds each entry from the CURRENT catalog, so a
// file exported before a class's time was set (or while it differed) reflects today's time
// on import instead of the stale state captured at export. Manual entries have no catalog
// row to resolve against, so they're carried in full.
function classRef(c) {
  return c.manual ? cleanManual(c)
    : { year: c.year, term: c.term, sbjt_cd: c.sbjt_cd, lt_no: c.lt_no };
}
function cleanManual(c) {
  return { year: c.year ?? "", term: c.term || "MANUAL", name: c.name,
    sbjt_cd: c.sbjt_cd, lt_no: c.lt_no, professor: c.professor,
    credits: c.credits ?? null, slots: c.slots || [], manual: true };
}
// shape a stored entry from a catalog or manual class (shared by addToTT, toggleWish, resolveEntries)
function entryFrom(c) {
  return { year: c.year, term: c.term, name: c.name, sbjt_cd: c.sbjt_cd, lt_no: c.lt_no,
    professor: c.professor, credits: c.credits, slots: c.slots || [], manual: c.manual || undefined };
}
// label a dropped ref for the import notice. New (connection-only) files carry no name,
// so fall back to the course/section codes; old full-data files still show the name.
function dropLabel(c) { return c.name || `${c.sbjt_cd}-${c.lt_no}`; }
// Rebuild exported entries against today's catalog. Returns {entries, dropped}, where
// dropped lists refs no longer in the catalog (e.g. cancelled — nothing to rebuild from).
// Returns null if the catalog lookup fails (offline) so callers abort without wiping data.
async function resolveEntries(arr) {
  const valid = arr.filter((c) => c && c.sbjt_cd && c.lt_no);
  const refs = valid.filter((c) => !c.manual);
  let cur;
  try {
    cur = new Map((await lookupLocal(refs.map((c) => [c.year, c.term, c.sbjt_cd, c.lt_no])))
      .map((c) => [classKey(c), c]));
    // restoring while a term file is unreachable would drop its classes as "cancelled"
    if (refs.length && catalogUnavailable(refs.map(semKey))) throw new Error("catalog unavailable");
  } catch { notify("강좌 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요."); return null; }
  const entries = [], dropped = [];
  for (const c of valid) {                  // preserve original order
    if (c.manual) { if (c.name) entries.push(cleanManual(c)); continue; }
    const now = cur.get(classKey(c));
    if (now) entries.push(entryFrom(now)); else dropped.push(c);   // ref gone from catalog
  }
  return { entries, dropped };
}

// Shared import preamble: parse the uploaded JSON, accept either a bare array or
// a {version, <key>: [...]} envelope, then resolve refs against the live catalog.
// Returns resolveEntries' {entries, dropped} or null (already alerted) on any failure.
async function readImportFile(file, key, label) {
  let data;
  try { data = JSON.parse(await file.text()); }
  catch { notify(`불러올 수 없는 ${label} 파일입니다.`); return null; }
  const arr = Array.isArray(data) ? data : (_isRecord(data) ? data[key] : null);
  if (!Array.isArray(arr)) { notify(`불러올 수 없는 ${label} 파일입니다.`); return null; }
  try { _validateImportEntries(arr, label); }
  catch (e) { notify(`${label} JSON 형식이 올바르지 않습니다.`); console.warn(e.message); return null; }
  return await resolveEntries(arr);
}

// loadable timetable file: our own JSON, re-imported by importTTJson below
function exportTTJson() {
  if (!timetable.length) { notify("시간표가 비어 있습니다."); return; }
  downloadJson({ version: 2, timetable: timetable.map(classRef) }, "timetable.json");
}
// A timetable file belongs to one semester (the one most of its classes are from):
// import switches there, never mixes it into another semester's sheet, and asks
// before replacing a sheet that already has classes.
async function importTTJson(file) {
  const res = await readImportFile(file, "timetable", "시간표");
  if (!res) return;                         // lookup failed — keep current timetable
  const n = new Map();
  for (const c of res.entries) if (!c.manual && c.year) n.set(semKey(c), (n.get(semKey(c)) || 0) + 1);
  const target = [...n].sort((a, b) => b[1] - a[1])[0]?.[0] || meta.cur;
  const entries = res.entries.filter((c) => c.manual || !c.year || semKey(c) === target);
  const otherTerm = res.entries.length - entries.length;
  if (target !== meta.cur) switchSemester(target);
  let mode = meta.active < 0 ? "new" : "replace";
  if (meta.active >= 0 && timetable.length) {
    mode = await askChoice(`${semLabel(target)} 강좌 ${entries.length}개를 가져옵니다. 지금 '${meta.names[activeId()]}'에 강좌가 있습니다.`,
      [["new", "새 시간표로"], ["replace", "이 시간표 교체"], [null, "취소"]]);
    if (!mode) return;
  }
  if (mode === "new") {
    const before = meta.ids.length;
    addSheet();
    if (meta.ids.length === before) return;   // sheet limit reached (already notified)
  } else pushUndo();
  timetable = entries;
  _commitTT();
  const notes = [];
  if (otherTerm) notes.push(`다른 학기 강좌 ${otherTerm}개는 가져오지 않았습니다.`);
  if (res.dropped.length)
    notes.push(`현재 강의 목록에 없어 제외된 강좌 ${res.dropped.length}개:\n${res.dropped.map(dropLabel).join(", ")}`);
  if (notes.length) notify(notes.join("\n"));
  else showToast(`${semLabel(target)} '${meta.names[activeId()]}'에 ${entries.length}개 강좌를 가져왔습니다`);
}
function exportWishlist() {
  if (!wishlist.length) { notify("찜한 강좌가 없습니다."); return; }
  downloadJson({ version: 2, wishlist: wishlist.map(classRef) }, "wishlist.json");
}
// merge (dedupe by classKey) rather than replace, so importing on another device adds
// to — never wipes — the local list.
async function importWishlist(file) {
  const res = await readImportFile(file, "wishlist", "찜 목록");
  if (!res) return;
  const have = new Set(wishlist.map(classKey));
  let added = 0;
  for (const c of res.entries) {
    const k = classKey(c);
    if (have.has(k)) continue;
    have.add(k); wishlist.push(c); added++;
  }
  saveWishlist(); renderWishlist(); refreshCardStates();
  const tail = res.dropped.length
    ? `\n현재 강의 목록에 없어 제외된 강좌 ${res.dropped.length}개: ${res.dropped.map(dropLabel).join(", ")}`
    : "";
  notify(`${added}개 추가됨 (총 ${wishlist.length}개).${tail}`);
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
// render the on-screen grid to PNG, reading live DOM geometry so it mirrors what's
// shown (positions, colors, conflict outlines).
// wrap text to fit maxW (char-level — works for Korean without spaces). measureText
// reads the ctx's CURRENT font, so set the font before calling.
function _wrapText(ctx, text, maxW) {
  const out = [];
  let line = "";
  for (const ch of String(text || "")) {
    if (ch === "\n") { out.push(line); line = ""; continue; }
    const t = line + ch;
    if (line && ctx.measureText(t).width > maxW) { out.push(line); line = ch; }
    else line = t;
  }
  if (line) out.push(line);
  return out;
}
async function exportTTPng() {
  flushUI();                                  // grid may have a pending coalesced render
  if (document.fonts?.ready) { try { await document.fonts.ready; } catch { /* ignore */ } }
  const root = $("#ttGrid");
  const ttx = root && root.querySelector(".ttx");
  if (!ttx) { notify("시간표가 비어 있습니다."); return; }
  const base = root.getBoundingClientRect();   // includes the separate header row
  const scale = 2, TOP = 38;
  const credits = timetable.reduce((n, c) => n + (c.removed ? 0 : (Number(c.credits) || 0)), 0);
  const title = `${meta.names[activeId()] || "시간표"} · ${semLabel(meta.cur)} · 총 ${credits}학점`;
  const tba = timetable.filter((c) => !c.removed && !(c.slots || []).some((x) => x.start_time));
  const measure = document.createElement("canvas").getContext("2d");
  measure.font = "500 12px 'Noto Sans KR', sans-serif";
  const tbaLines = tba.length ? _wrapText(measure,
    "시간미정: " + tba.map((c) => `${c.name}${c.lt_no ? `(${c.lt_no})` : ""}`).join(", "), base.width - 24) : [];
  const BOTTOM = tbaLines.length ? 28 + tbaLines.length * 18 : 0;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(base.width * scale);
  canvas.height = Math.ceil((base.height + TOP + BOTTOM) * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.textBaseline = "middle";
  ctx.fillStyle = PNG_THEME.paper; ctx.fillRect(0, 0, base.width, base.height + TOP + BOTTOM);
  ctx.fillStyle = PNG_THEME.ink; ctx.font = "700 16px 'Noto Sans KR', sans-serif"; ctx.textAlign = "left";
  ctx.fillText(title, 12, TOP / 2);
  ctx.font = "500 12px 'Noto Sans KR', sans-serif"; ctx.fillStyle = PNG_THEME.muted;
  tbaLines.forEach((ln, i) => ctx.fillText(ln, 12, TOP + base.height + 24 + i * 18));
  ctx.translate(0, TOP);
  const box = (e) => {
    const r = e.getBoundingClientRect();
    return { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
  };
  ctx.fillStyle = PNG_THEME.paper; ctx.fillRect(0, 0, base.width, base.height);
  // grid lines under the blocks (always clean Light PNG theme regardless of screen theme)
  ctx.strokeStyle = PNG_THEME.grid; ctx.lineWidth = 1;
  root.querySelectorAll(".ttx-line:not(.half)").forEach((e) => {
    const b = box(e), y = Math.round(b.y);
    ctx.beginPath(); ctx.moveTo(b.x, y); ctx.lineTo(b.x + b.w, y); ctx.stroke();
  });
  ctx.save(); ctx.strokeStyle = PNG_THEME.halfGrid; ctx.setLineDash([3, 3]);
  root.querySelectorAll(".ttx-line.half").forEach((e) => {
    const b = box(e), y = Math.round(b.y);
    ctx.beginPath(); ctx.moveTo(b.x, y); ctx.lineTo(b.x + b.w, y); ctx.stroke();
  });
  ctx.restore();
  root.querySelectorAll(".ttx-col").forEach((e) => {
    const b = box(e), x = Math.round(b.x);
    ctx.beginPath(); ctx.moveTo(x, b.y); ctx.lineTo(x, b.y + b.h); ctx.stroke();
  });
  ctx.font = "700 12px 'Noto Sans KR', sans-serif"; ctx.textAlign = "center"; ctx.fillStyle = PNG_THEME.ink;
  root.querySelectorAll(".ttx-hd").forEach((e) => {
    const b = box(e); ctx.fillText(e.textContent, b.x + b.w / 2, b.y + b.h / 2);
  });
  ctx.font = "500 11px 'Noto Sans KR', sans-serif"; ctx.textAlign = "right"; ctx.fillStyle = PNG_THEME.faint;
  root.querySelectorAll(".ttx-hour").forEach((e) => {
    const b = box(e); ctx.fillText(e.textContent, b.x + b.w, b.y + 3);
  });
  root.querySelectorAll(".ttx-block").forEach((e) => {
    if (e.classList.contains("preview")) return;   // skip the hover ghost
    const b = box(e);
    const ci = Number(e.dataset.courseIndex) % PNG_THEME.course.length || 0;
    const isRemoved = e.classList.contains("removed");
    ctx.fillStyle = isRemoved ? PNG_THEME.removedBg : PNG_THEME.courseBg[ci];
    roundRect(ctx, b.x, b.y, b.w, b.h, 4); ctx.fill();
    if (!isRemoved) {
      ctx.fillStyle = PNG_THEME.course[ci];
      ctx.fillRect(b.x, b.y + 3, 3, Math.max(0, b.h - 6));
    }
    if (e.classList.contains("conflict")) {
      ctx.strokeStyle = PNG_THEME.conflict; ctx.lineWidth = 2;
      roundRect(ctx, b.x + 1, b.y + 1, b.w - 2, b.h - 2, 3); ctx.stroke();
    } else if (e.classList.contains("changed")) {
      ctx.save(); ctx.strokeStyle = PNG_THEME.warning; ctx.lineWidth = 2; ctx.setLineDash([4, 3]);
      roundRect(ctx, b.x + 1, b.y + 1, b.w - 2, b.h - 2, 3); ctx.stroke(); ctx.restore();
    }
    ctx.fillStyle = isRemoved ? PNG_THEME.muted : PNG_THEME.ink; ctx.textAlign = "left";
    const padX = 7, innerW = b.w - padX * 2, bottom = b.y + b.h - 2;
    let ty = b.y + 12;
    ctx.font = "700 11px 'Noto Sans KR', sans-serif";
    const rawName = (e.querySelector(".b-name")?.textContent || "") + (isRemoved ? " (폐강)" : "");
    for (const ln of _wrapText(ctx, rawName, innerW)) {
      if (ty > bottom) break;                 // ran out of vertical room in the block
      ctx.fillText(ln, b.x + padX, ty);
      if (isRemoved) {
        const w = Math.min(innerW, ctx.measureText(ln).width);
        ctx.strokeStyle = PNG_THEME.muted; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(b.x + padX, ty); ctx.lineTo(b.x + padX + w, ty); ctx.stroke();
      }
      ty += 12;
    }
    ctx.font = "500 10px 'Noto Sans KR', sans-serif";
    ctx.fillStyle = isRemoved ? PNG_THEME.muted : PNG_THEME.meta;
    ty += 2;                                   // small gap before the meta lines
    outer: for (const s of e.querySelectorAll("small")) {
      for (const ln of _wrapText(ctx, s.textContent, innerW)) {
        if (ty > bottom) break outer;
        ctx.fillText(ln, b.x + padX, ty); ty += 11;
      }
    }
  });
  canvas.toBlob((blob) => downloadBlob(blob, "timetable.png"), "image/png");
}

// ---------- calendar (.ics) ----------
const ICS_DAY = [1, 2, 3, 4, 5, 6, 0];  // day_index (Mon=0..Sun=6) -> JS getDay (Sun=0)
function icsEscape(s) {
  return String(s || "").replace(/\\/g, "\\\\").replace(/[,;]/g, (m) => "\\" + m)
    .replace(/\n/g, "\\n");
}
const pad2 = (n) => String(n).padStart(2, "0");
const icsDate = (d) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
// first calendar date >= start that falls on the given day_index
function firstOnWeekday(startStr, dayIndex) {
  const [y, m, d] = startStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d, 12, 0, 0);   // noon avoids DST/tz edges
  const target = ICS_DAY[dayIndex];
  for (let i = 0; i < 7; i++) {
    if (dt.getDay() === target) return dt;
    dt.setDate(dt.getDate() + 1);
  }
  return dt;
}
// RFC5545 line fold at <=75 octets (UTF-8 aware; continuation lines start with a space)
function foldIcs(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = []; let cur = "", bytes = 0, first = true;
  for (const ch of line) {
    const cb = enc.encode(ch).length;
    if (bytes + cb > (first ? 75 : 74)) {
      out.push((first ? "" : " ") + cur); cur = ""; bytes = 0; first = false;
    }
    cur += ch; bytes += cb;
  }
  out.push((first ? "" : " ") + cur);
  return out.join("\r\n");
}
// Shared date-range check + weekly recurrence expansion for ICS & Google Calendar.
function _timetableRecurrences() {
  const start = $("#icsStart").value, end = $("#icsEnd").value;
  if (!start || !end) return { error: "missing" };
  if (end < start) return { error: "order" };
  const [ey, em, ed] = end.split("-").map(Number);
  const endYmd = `${ey}${pad2(em)}${pad2(ed)}`;
  // RRULE UNTIL must be UTC: 23:59:59 KST (UTC+9) on the end date == 14:59:59Z
  const until = `${endYmd}T145959Z`;
  const items = [];
  for (const c of timetable) {
    if (c.removed) continue;
    for (const s of (c.slots || [])) {
      if (s.day_index == null || !s.start_time || !s.end_time) continue;
      const first = firstOnWeekday(start, s.day_index);
      if (icsDate(first) > endYmd) continue;     // first occurrence past the range
      items.push({ c, s, first, desc: `${c.professor || "미정"} · ${c.sbjt_cd}(${c.lt_no})` });
    }
  }
  return { until, items };
}
// one weekly recurring event per meeting block, Asia/Seoul, repeating until end date
function exportTTIcs() {
  if (!timetable.length) { notify("시간표가 비어 있습니다."); return; }
  const rec = _timetableRecurrences();
  if (rec.error === "missing") { notify("개강일과 종강일을 입력하세요."); $("#icsStart")?.focus(); return; }
  if (rec.error === "order") { notify("종료일이 시작일보다 빠릅니다."); return; }
  if (!rec.items.length) { notify("내보낼 시간 정보가 있는 강좌가 없습니다 (시간미정 제외)."); return; }
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const L = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//class-checker//timetable//KO",
    "CALSCALE:GREGORIAN",
    "BEGIN:VTIMEZONE", "TZID:Asia/Seoul",
    "BEGIN:STANDARD", "TZOFFSETFROM:+0900", "TZOFFSETTO:+0900",
    "TZNAME:KST", "DTSTART:19700101T000000", "END:STANDARD", "END:VTIMEZONE",
  ];
  rec.items.forEach(({ c, s, first, desc }, idx) => {
    const day = icsDate(first);
    L.push("BEGIN:VEVENT",
      `UID:${c.year}-${c.term}-${c.sbjt_cd}-${c.lt_no}-${s.day_index}-${idx + 1}@class-checker`,
      `DTSTAMP:${stamp}`,
      `SUMMARY:${icsEscape(c.name)}`,
      `DESCRIPTION:${icsEscape(desc)}`,
      `DTSTART;TZID=Asia/Seoul:${day}T${s.start_time.replace(":", "")}00`,
      `DTEND;TZID=Asia/Seoul:${day}T${s.end_time.replace(":", "")}00`,
      `RRULE:FREQ=WEEKLY;UNTIL=${rec.until}`,
      "END:VEVENT");
  });
  L.push("END:VCALENDAR");
  const text = L.map(foldIcs).join("\r\n") + "\r\n";
  downloadBlob(new Blob([text], { type: "text/calendar;charset=utf-8" }), "timetable.ics");
  const skipped = calendarSkipNote();
  if (skipped) notify(`캘린더 파일을 만들었습니다. ${skipped}`);
}

// ---------- Google Calendar (client-side GIS token + Calendar API) ----------
const GCAL_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const GCAL_EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
let _gisLoaded;
// load Google Identity Services on demand (no Google script unless used)
function loadGis() {
  if (!_gisLoaded) {
    _gisLoaded = _loadScript(
      "https://accounts.google.com/gsi/client",
      () => !!(window.google && google.accounts && google.accounts.oauth2),
      "GIS 스크립트 로드 실패 (네트워크 확인)",
      { async: true, defer: true },
    ).catch((e) => { _gisLoaded = null; throw e; });
  }
  return _gisLoaded;
}
// OAuth client id is not a secret; keep it in localStorage, prompt once
function getGoogleClientId() {
  // production: baked into config.js (client_id is public, not a secret)
  if (window.GOOGLE_CLIENT_ID) return window.GOOGLE_CLIENT_ID;
  // dev fallback: prompt once and remember
  let id = localStorage.getItem("google_client_id") || "";
  if (!id) {
    id = (prompt("Google OAuth Client ID (…apps.googleusercontent.com):") || "").trim();
    if (id) localStorage.setItem("google_client_id", id);
  }
  return id;
}
function gcalToken(clientId) {
  return new Promise((res, rej) => {
    const tc = google.accounts.oauth2.initTokenClient({
      client_id: clientId, scope: GCAL_SCOPE,
      callback: (r) => r && r.access_token ? res(r.access_token) : rej(new Error(r && r.error || "토큰 없음")),
      error_callback: (e) => rej(new Error((e && e.type) || "OAuth 취소/오류")),
    });
    tc.requestAccessToken();
  });
}
// reuse the ICS recurrence model: one weekly event per meeting block, Asia/Seoul
function buildCalEvents() {
  const rec = _timetableRecurrences();
  if (rec.error) return null;
  return rec.items.map(({ c, s, first: f, desc }) => {
    const ymd = `${f.getFullYear()}-${pad2(f.getMonth() + 1)}-${pad2(f.getDate())}`;
    return {
      summary: c.name,
      description: desc,
      start: { dateTime: `${ymd}T${s.start_time}:00`, timeZone: "Asia/Seoul" },
      end: { dateTime: `${ymd}T${s.end_time}:00`, timeZone: "Asia/Seoul" },
      recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${rec.until}`],
    };
  });
}
async function exportToGoogleCalendar() {
  if (!timetable.length) { notify("시간표가 비어 있습니다."); return; }
  const events = buildCalEvents();
  if (!events) { notify("시작일과 종료일을 확인하세요."); return; }
  if (!events.length) { notify("내보낼 시간 정보가 있는 강좌가 없습니다 (시간미정 제외)."); return; }
  const clientId = getGoogleClientId();
  if (!clientId) return;
  const btn = $("#ttGcal"); const label = btn.textContent; btn.disabled = true;
  btn.textContent = "연결 중…";
  try {
    await loadGis();
    const token = await gcalToken(clientId);
    let ok = 0, fail = 0, firstErr = "";
    for (const ev of events) {
      const r = await fetch(GCAL_EVENTS_URL, {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(ev),
      });
      if (r.ok) { ok++; }
      else {
        fail++;
        if (!firstErr) {                       // surface why Google rejected it
          let msg = "";
          try { msg = (await r.json()).error?.message || ""; } catch { /* non-JSON */ }
          firstErr = `${r.status} ${msg}`.trim();
        }
      }
      btn.textContent = `추가 중… ${ok + fail}/${events.length}`;
    }
    const skipped = calendarSkipNote();
    notify(`Google Calendar 추가: 성공 ${ok}건` +
      (fail ? `, 실패 ${fail}건\n사유: ${firstErr}` : "") + (skipped ? `\n${skipped}` : ""));
  } catch (e) {
    // a bad/rejected client id is the common cause — let the user re-enter it
    if (String(e.message || e).includes("client")) localStorage.removeItem("google_client_id");
    notify("Google Calendar 연동 실패: " + (e.message || e));
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}

// ---------- 인원 추이 (enrollment trend) ----------
const SVGNS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  for (const c of kids) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const TREND_SERIES = [
  { k: "a", name: "신청", color: "var(--trend-applied)", width: 2.25, dash: "", marker: "circle" },
  { k: "c", name: "장바구니", color: "var(--trend-cart)", width: 2, dash: "7 3", marker: "square" },
  { k: "e", name: "수강", color: "var(--trend-enrolled)", width: 2.25, dash: "2 3", marker: "diamond" },
];
// Neutral chart colors come from the theme tokens (light/dark), read at draw time.
let TREND_FAINT = "#606B82", TREND_LABEL = "#505B72", TREND_GRID = "#E0E4ED",
  TREND_LINE = "#606B82", TREND_GAP = "#EEF0F6";
function _trendThemeColors() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, dflt) => css.getPropertyValue(name).trim() || dflt;
  TREND_FAINT = v("--trend-quota", TREND_FAINT);
  TREND_LABEL = v("--trend-label", TREND_LABEL);
  TREND_GRID = v("--trend-grid", TREND_GRID);
  TREND_LINE = v("--trend-guide", TREND_LINE);
  TREND_GAP = v("--trend-gap", TREND_GAP);
}
let _trend = { key: null, data: null, t: [], classes: [], byKey: new Map() };
let _trendInited = false;

// lazy: build the term picker + load the default term the first time the page shows.
// Returns the same promise to every caller, so a deep link can wait for it.
function ensureTrend() {
  if (!_trendInited) _trendInited = _initTrend();
  return _trendInited;
}
async function _initTrend() {
  const sel = $("#trendTerm"); if (!sel) return;
  const idx = await dataIndex();
  sel.replaceChildren();
  _termsNewestFirst(idx.terms).forEach((t) => sel.append(el("option",
    { value: `${t.year}|${t.term}` }, `${t.year} ${SEMESTER_LABEL[t.term] || t.term}`)));
  const want = `${(window.SEARCH_DEFAULT_YEAR || "").toString().trim()}|${resolveTermDefault(window.SEARCH_DEFAULT_TERM)}`;
  if ([...sel.options].some((o) => o.value === want)) sel.value = want;
  sel.addEventListener("change", loadTrendTerm);
  const inp = $("#trendClass");
  let _trendPickTimer = null;
  inp.addEventListener("input", () => {
    clearTimeout(_trendPickTimer);
    _trendPickTimer = setTimeout(() => renderTrendResults(inp.value), 120);
  });
  inp.addEventListener("focus", () => renderTrendResults(inp.value));
  inp.addEventListener("keydown", trendResultsKey);
  $("#trendMetric").addEventListener("change", () => { if (_trend.key) drawTrendChart(); });
  $("#trendPrev")?.addEventListener("click", () => shiftTrendWindow(-1));
  $("#trendAll")?.addEventListener("click", () => { if (!_trend.all) showAllTrendWindows(); });
  $("#trendNext")?.addEventListener("click", () => shiftTrendWindow(1));
  $("#trendFeedMode")?.addEventListener("change", () => renderTrendFeed());
  $("#trendFeedHours")?.addEventListener("change", () => renderTrendFeed());
  $("#trendFeedMore")?.addEventListener("click", () => {
    _feedShown += TREND_FEED_PAGE;
    renderTrendFeed("more");
  });
  $("#trendShare")?.addEventListener("click", (e) => {
    if (_trend.key) copyLink(shareUrl(trendHash(_trend.year, _trend.term, _trend.key)), e.currentTarget);
  });
  document.addEventListener("click", (e) => {     // close the results list on outside click
    if (!e.target.closest(".trend-search")) $("#trendResults")?.classList.add("hidden");
  });
  await loadTrendTerm();
}

let _trendSeq = 0;
async function loadTrendTerm() {
  const sel = $("#trendTerm"); if (!sel || !sel.value) return;
  const seq = ++_trendSeq;
  const [year, term] = sel.value.split("|");
  // a new term drops the old class from the address bar (a deep link re-adds it)
  if (parseHash().route === "trend" && parseHash().param) history.replaceState(null, "", "#trend");
  $("#trendShare")?.classList.add("hidden");
  _feedWindows.clear(); _feedJoined = null;   // the feed's archive windows belong to one term
  $("#trendClass").value = "";
  $("#trendResults").replaceChildren(); $("#trendResults").classList.add("hidden");
  const idx = await dataIndex();
  if (seq !== _trendSeq) return;
  const meta = idx.terms.find((t) => t.year === year && t.term === term);
  if (!meta || !meta.trend) {
    _trend = { key: null, data: null, t: [], classes: [], byKey: new Map() };
    updateTrendWinNav();
    setTrendPickerEnabled(false);
    renderTrendFeed();
    const prev = _newestTermWith(idx.terms, (t) => !!t.trend, `${year}|${term}`);
    showTrendMsg("이 학기는 아직 수집된 인원 데이터가 없습니다.", prev && {
      label: `${prev.label} 보기`,
      onClick: () => { const sel = $("#trendTerm"); sel.value = `${prev.year}|${prev.term}`; loadTrendTerm(); },
    });
    return;
  }
  showTrendMsg("불러오는 중…");
  let data;
  try {
    data = await _fetchJson("data/trend/" + meta.trend, _validateTrendData,
      { label: "trend", source: `trend ${meta.trend}` });
  } catch (e) {
    if (seq !== _trendSeq) return;
    console.warn(`trend ${meta.trend} rejected: ${e.message}`);
    _trend = { key: null, data: null, t: [], classes: [], byKey: new Map(), year, term };
    updateTrendWinNav();
    setTrendPickerEnabled(false);
    renderTrendFeed();
    showTrendMsg("데이터를 불러오지 못했습니다.");
    return;
  }
  if (seq !== _trendSeq) return;
  const rows = await termRows(year, term);   // names/prof for the picker
  if (seq !== _trendSeq) return;
  const info = new Map(rows.map((c) =>
    [`${c.sbjt_cd}(${c.lt_no})`, { name: c.name, prof: c.professor || "" }]));
  const classes = Object.keys(data.series).map((key) => {
    const m = info.get(key) || {};
    return { key, name: m.name || key, prof: m.prof || "",
             label: `${m.name || key}${m.prof ? " · " + m.prof : ""}` };
  }).sort((a, b) => _collate(a.name, b.name));
  const archives = meta.trendArchives || 0;   // frozen chunks before the live window
  // each archive's first pass time: lets the feed fetch the chunks a period
  // needs in one go (older exports lack it; the feed then walks back)
  const starts = Array.isArray(meta.trendArchiveStarts)
    && meta.trendArchiveStarts.length === archives
    && meta.trendArchiveStarts.every(_isInteger) ? meta.trendArchiveStarts : null;
  _trend = { key: null, data, live: data, t: data.t, classes, archiveStarts: starts,
             byKey: new Map(classes.map((c) => [c.key, c.label])), year, term,
             file: meta.trend, archives, win: archives,
             winCache: new Map([[archives, data]]) };
  renderTrendFeed();
  updateTrendWinNav();
  setTrendPickerEnabled(classes.length > 0);
  if (archives && archives <= TREND_ALL_MAX_WINDOWS) showAllTrendWindows();
  const closedNote = data.closed ? ` · 마감${data.closedAt ? " " + data.closedAt.slice(0, 10) : ""}` : "";
  showTrendMsg(classes.length
    ? `강좌를 검색해 선택하세요 (${classes.length.toLocaleString()}개 강좌 · ${data.t.length}개 시점)${closedNote}`
    : "이 학기는 아직 수집된 인원 데이터가 없습니다.");
}
// ---------- trend time-window paging (live file + frozen archive chunks) ----------
function trendWinFile(i) {
  // archive i < archives: trend_<year>_<term>_wNNN.json; i == archives: live file
  if (i >= _trend.archives) return _trend.file;
  return _trend.file.replace(/\.json$/, `_w${String(i).padStart(3, "0")}.json`);
}
function trendWinRange(d) {
  const t = d.t || [], tz = d.tz || TREND_TZ;
  return t.length ? `${fmtTs(t[0], tz)}~${fmtTs(t[t.length - 1], tz)}` : "-";
}
function updateTrendWinNav() {
  const nav = $("#trendWinNav"); if (!nav) return;
  const has = !!_trend.data;
  nav.classList.toggle("hidden", !has);
  if (!has) return;
  const all = $("#trendAll");
  if (all) {
    all.hidden = !_trend.archives;
    all.setAttribute("aria-pressed", String(!!_trend.all));
    all.classList.toggle("on", !!_trend.all);
  }
  if (_trend.all) {
    $("#trendWinLabel").textContent = `전체 기간 (${trendWinRange(_trend.data)})`;
    $("#trendPrev").disabled = false;           // -> the newest window
    $("#trendNext").disabled = true;
    return;
  }
  const live = _trend.win >= _trend.archives;
  $("#trendWinLabel").textContent = live
    ? `최신 구간 (${trendWinRange(_trend.data)})`
    : `구간 ${_trend.win + 1}/${_trend.archives + 1} (${trendWinRange(_trend.data)})`;
  $("#trendPrev").disabled = _trend.win <= 0;
  $("#trendNext").disabled = live;
}
// the whole collection span: every archive window joined with the live one
async function showAllTrendWindows() {
  if (!_trend.live || !_trend.archives) return;
  const seq = _trendSeq;
  $("#trendWinLabel").textContent = "불러오는 중…";
  let data;
  try { data = await feedData(0); } catch (e) { if (seq === _trendSeq) updateTrendWinNav(); return; }
  if (seq !== _trendSeq || !_trend.live || data.t[data.t.length - 1] !== _trend.live.t[_trend.live.t.length - 1]) return;
  Object.assign(_trend, { all: true, data, t: data.t });
  updateTrendWinNav();
  if (_trend.key && data.series[_trend.key]) drawTrendChart();
}
const TREND_ALL_MAX_WINDOWS = 12;   // more than this: open on the newest window (download size)
async function shiftTrendWindow(delta) {
  if (_trend.all) {                  // 전체 기간 -> ◀ goes to the newest window
    if (delta > 0) return;
    Object.assign(_trend, { all: false, win: _trend.archives, data: _trend.live, t: _trend.live.t });
    updateTrendWinNav();
    if (_trend.key) drawTrendChart();
    return;
  }
  const seq = _trendSeq;
  const target = _trend.win + delta;
  if (!_trend.data || target < 0 || target > _trend.archives) return;
  let data = _trend.winCache.get(target);
  if (data) {                        // LRU: re-insert so it is the newest entry
    _trend.winCache.delete(target);
    _trend.winCache.set(target, data);
  } else {
    const file = trendWinFile(target);
    $("#trendWinLabel").textContent = "불러오는 중…";
    try {
      data = await _fetchJson("data/trend/" + file, _validateTrendData,
        { label: "trend", source: `trend ${file}` });
      if (seq !== _trendSeq) return;
      _trend.winCache.set(target, data);
      // Bounded: paging back through a whole semester used to keep every
      // window alive at once. The live window (the entry point) is kept.
      for (const k of _trend.winCache.keys()) {
        if (_trend.winCache.size <= TREND_WIN_CACHE) break;
        if (k !== _trend.archives && k !== target) _trend.winCache.delete(k);
      }
    } catch (e) {
      if (seq !== _trendSeq) return;
      console.warn(`trend window ${file} rejected: ${e.message}`);
      updateTrendWinNav();   // restore the label; stay on the current window
      return;
    }
  }
  if (seq !== _trendSeq) return;
  _trend.win = target;
  _trend.data = data;
  _trend.t = data.t;
  updateTrendWinNav();
  if (_trend.key) {
    if (data.series[_trend.key]) drawTrendChart();
    else showTrendMsg("이 구간에는 선택한 강좌의 표본이 없습니다.");
  }
}

function setTrendPickerEnabled(on) {
  const inp = $("#trendClass"), m = $("#trendMetric");
  if (inp) { inp.disabled = !on; inp.placeholder = on ? "강좌 검색 (이름)" : "수집된 데이터 없음"; if (!on) inp.value = ""; }
  if (m) m.disabled = !on;
}

// fuzzy class picker (same relevance ranking as the main search: nameScore over
// the classes that have a trend series), rendered as a clickable results list
function renderTrendResults(q) {
  const ul = $("#trendResults"); if (!ul) return;
  if (!_trend.classes || !_trend.classes.length) {   // no trend data for this term
    ul.classList.add("hidden"); return;
  }
  q = (q || "").trim();
  let items = _trend.classes;
  if (q) items = items
    .map((c) => ({ c, s: Math.max(nameScore(c.name, q), nameScore(c.label, q)) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || _collate(a.c.name, b.c.name))
    .map((x) => x.c);
  ul.replaceChildren();
  _trend._results = items.slice(0, 50);
  _trend._active = -1;
  if (!items.length) {
    ul.append(el("li", { className: "r-empty" }, "일치하는 강좌가 없습니다"));
    ul.classList.remove("hidden");
    return;
  }
  _trend._results.forEach((c) => {
    const li = el("li", { role: "option" },
      el("div", { className: "r-name" }, c.name),
      el("div", { className: "r-sub" }, `${c.prof ? c.prof + " · " : ""}${c.key}`));
    li.addEventListener("mousedown", (e) => { e.preventDefault(); pickTrendClass(c); });
    ul.append(li);
  });
  ul.classList.remove("hidden");
}
// keyboard: ↓/↑ move the highlight, Enter picks (top result if none highlighted), Esc closes
function trendResultsKey(e) {
  const ul = $("#trendResults");
  const res = _trend._results || [];
  if (e.key === "Escape") { ul.classList.add("hidden"); return; }
  if (e.key === "Enter") {
    if (ul.classList.contains("hidden") || !res.length) {
      renderTrendResults($("#trendClass").value);   // open the list if it was closed
      return;
    }
    e.preventDefault();
    pickTrendClass(res[_trend._active >= 0 ? _trend._active : 0]);
    return;
  }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  if (!res.length) return;
  e.preventDefault();
  _trend._active = e.key === "ArrowDown"
    ? Math.min((_trend._active < 0 ? -1 : _trend._active) + 1, res.length - 1)
    : Math.max(_trend._active - 1, 0);
  [...ul.children].forEach((li, i) => li.classList.toggle("active", i === _trend._active));
  ul.children[_trend._active]?.scrollIntoView({ block: "nearest" });
}
function pickTrendClass(c) {
  if (!c) return;
  _trend.key = c.key;
  $("#trendClass").value = c.label;
  $("#trendResults").classList.add("hidden");
  // the address bar always names the chart on screen, so it can be shared as is
  history.replaceState(null, "", trendHash(_trend.year, _trend.term, c.key));
  $("#trendShare")?.classList.remove("hidden");
  drawTrendChart();
}

// '강의 상세' / '담기' for the charted class, resolved from the term's catalog
async function _wireTrendCourseButtons(key) {
  const det = $("#trendDetail"), add = $("#trendAdd");
  if (!det || !add) return;
  det.classList.add("hidden"); add.classList.add("hidden");
  const m = /^(.*)\((\w+)\)$/.exec(key || ""); if (!m) return;
  const { year, term } = _trend;
  const [row] = await lookupLocal([[year, term, m[1], m[2]]]).catch(() => []);
  if (!row || _trend.key !== key) return;
  det.onclick = () => openDetail(row);
  const added = timetable.some((x) => classKey(x) === classKey(row));
  if (added) add.replaceChildren(document.createTextNode("담김"), icon("check", "is-sm"));
  else add.textContent = semKey(row) !== meta.cur ? `${semLabel(semKey(row))} 시간표에 담기` : "담기";
  add.classList.toggle("icon-label", added);
  add.disabled = added;
  add.onclick = () => { addToTT(row); _wireTrendCourseButtons(key); };
  det.classList.remove("hidden"); add.classList.remove("hidden");
}
// meeting times per "code(lt)" for the feed, from the term's class file
const _trendTimes = new Map();   // "year|term" -> Map(key -> "월 09:00~10:15, …")
async function trendTimesFor(year, term) {
  const k = `${year}|${term}`;
  if (!_trendTimes.has(k)) {
    const rows = await termRows(year, term);
    _trendTimes.set(k, new Map(rows.map((c) => [`${c.sbjt_cd}(${c.lt_no})`, slotSummary(c.slots).join(", ")])));
  }
  return _trendTimes.get(k);
}
function showTrendMsg(t, action) {
  const m = $("#trendMsg");
  if (m) {
    m.replaceChildren(t);
    if (action) m.append(" ", el("button", { type: "button", className: "wish-mini",
      onclick: action.onClick }, action.label));
    m.classList.remove("hidden");
  }
  setTrendChartVisible(false);
}
// newest term (by calendar) that satisfies `has`, other than `exceptKey`
function _newestTermWith(terms, has, exceptKey) {
  return terms.filter((t) => `${t.year}|${t.term}` !== exceptKey && has(t))
    .sort((a, b) => semRankKey(`${b.year}|${b.term}`) - semRankKey(`${a.year}|${a.term}`))[0] || null;
}
function setTrendChartVisible(on) {
  $("#trendChartWrap")?.classList.toggle("hidden", !on);
  $("#trendLegend")?.classList.toggle("hidden", !on);
  if (on) $("#trendMsg")?.classList.add("hidden");
}
function niceCeil(v) {
  if (v <= 5) return 5;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}
// Pass times are absolute epoch seconds; labels are always in the collection
// timezone (KST), so a viewer abroad sees the same clock as the site's users.
const TREND_TZ = "Asia/Seoul";
const TREND_WIN_CACHE = 4;          // trend windows kept in memory at once
const TREND_GAP_S = 3 * 3600;       // no pass for this long: break the line
const _trendFmtCache = new Map();
function _trendParts(epoch, tz) {
  let f = _trendFmtCache.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric",
        day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    } catch {
      f = new Intl.DateTimeFormat("en-US", { timeZone: TREND_TZ, year: "numeric", month: "numeric",
        day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    }
    _trendFmtCache.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(epoch * 1000))) p[x.type] = x.value;
  return p;
}
const fmtTs = (epoch, tz = TREND_TZ) => { const p = _trendParts(epoch, tz); return `${+p.month}/${+p.day}`; };
const fmtTsFull = (epoch, tz = TREND_TZ) => {
  const p = _trendParts(epoch, tz); return `${+p.month}/${+p.day} ${p.hour}:${p.minute}`; };
function _tzOffset(epoch, tz) {     // seconds east of UTC at `epoch`
  const p = _trendParts(epoch, tz);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000 - epoch;
}
// Time ticks: local midnights for multi-day spans, round hours for short ones.
function _trendTicks(t0, t1, tz) {
  const span = Math.max(1, t1 - t0);
  const steps = [3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 7 * 86400, 14 * 86400];
  const step = steps.find((s) => span / s <= 6) || steps[steps.length - 1];
  const off = _tzOffset(t0, tz);
  const ticks = [];
  for (let x = Math.ceil((t0 + off) / step) * step - off; x <= t1; x += step) {
    const p = _trendParts(x, tz);
    const midnight = p.hour === "00" && p.minute === "00";
    ticks.push({ t: x, label: step >= 86400 || midnight ? `${+p.month}/${+p.day}` : `${p.hour}:00` });
  }
  return ticks;
}

function _trendMarker(shape, cx, cy, color) {
  if (shape === "square") return svgEl("rect", { x: cx - 2.75, y: cy - 2.75, width: 5.5, height: 5.5, fill: color });
  if (shape === "diamond") return svgEl("polygon", {
    points: `${cx},${cy - 3.5} ${cx + 3.5},${cy} ${cx},${cy + 3.5} ${cx - 3.5},${cy}`, fill: color });
  return svgEl("circle", { cx, cy, r: 3, fill: color });
}
function _trendPath(svg, arr, X, Y, color, t, opts = {}) {
  if (!arr) return;
  const { dashed = false, dash = dashed ? "10 4 2 4" : "", width = dashed ? 1.5 : 2.25, marker = "circle" } = opts;
  const n = t.length;
  let d = "", started = false;
  for (let i = 0; i < n; i++) {
    if (arr[i] == null) { started = false; continue; }   // break line over gaps
    if (i && t[i] - t[i - 1] > TREND_GAP_S) started = false;   // …and over collection gaps
    d += (started ? "L" : "M") + X(i) + " " + Y(arr[i]) + " ";
    started = true;
  }
  if (d) svg.append(svgEl("path", { d: d.trim(), fill: "none", stroke: color,
    "stroke-width": width, "stroke-dasharray": dash,
    "stroke-linejoin": "round", "stroke-linecap": "round" }));
  if (!dashed && n <= 150) for (let i = 0; i < n; i++) if (arr[i] != null)
    svg.append(_trendMarker(marker, X(i), Y(arr[i]), color));
}
// index of the pass nearest to time `x` (t is sorted ascending)
function _nearestPass(t, x) {
  let lo = 0, hi = t.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (t[mid] < x) lo = mid + 1; else hi = mid; }
  return lo > 0 && x - t[lo - 1] < t[lo] - x ? lo - 1 : lo;
}

const TREND_GAP_SEC = 6 * 3600;   // longer than this between passes = no collection
function drawTrendChart() {
  _trendThemeColors();
  const { data, key, t } = _trend;
  const s = trendSeriesOf(data, key); if (!s) return;
  const n = t.length, tz = data.tz || TREND_TZ;
  // metric chooser: 전체(all) or one of 신청/장바구니/수강 (so the cart→enrolled drop is readable)
  const metric = $("#trendMetric")?.value || "all";
  const visible = metric === "all" ? TREND_SERIES : TREND_SERIES.filter((d) => d.k === metric);
  // Drawn at (about) the on-screen width, so a phone does not shrink 10px
  // axis labels to 4px by scaling a 900-unit chart down.
  const W = Math.round(Math.min(900, Math.max(320, window.innerWidth - 72)));
  const H = W < 560 ? 260 : 360, padL = 44, padR = 16, padT = 14, padB = 30;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  let max = 1;
  for (const def of visible) for (const v of (s[def.k] || [])) if (v != null && v > max) max = v;
  for (const v of (s.q || [])) if (v != null && v > max) max = v;
  const niceMax = niceCeil(max);
  // x is TIME, not pass index: a night without passes or a weeks-long gap
  // between collection windows takes its real width instead of one step
  const t0 = t[0], span = t[n - 1] - t0;
  const XT = (x) => span <= 0 ? padL + plotW / 2 : padL + ((x - t0) / span) * plotW;
  const X = (i) => XT(t[i]);
  const Y = (v) => padT + plotH - (v / niceMax) * plotH;

  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img",
    "aria-label": `${(_trend.byKey && _trend.byKey.get(key)) || key} 인원 추이 차트` });
  for (let g = 0; g <= 4; g++) {
    const val = niceMax * g / 4, y = Y(val);
    svg.append(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: TREND_GRID, "stroke-width": 1 }));
    svg.append(svgEl("text", { x: padL - 6, y: y + 3, "text-anchor": "end", "font-size": 11, fill: TREND_LABEL }, String(Math.round(val))));
  }
  for (const tick of (span > 0 ? _trendTicks(t0, t[n - 1], tz) : [{ t: t0, label: fmtTs(t0, tz) }]))
    svg.append(svgEl("text", { x: XT(tick.t), y: H - 10, "text-anchor": "middle", "font-size": 11, fill: TREND_LABEL }, tick.label));
  // spans with no collection (between windows, a stopped collector): shaded + labelled
  for (let i = 1; i < n; i++) {
    if (t[i] - t[i - 1] <= TREND_GAP_SEC) continue;
    const x1 = XT(t[i - 1]), x2 = XT(t[i]);
    svg.append(svgEl("rect", { class: "trend-gap", x: x1, y: padT, width: Math.max(0, x2 - x1), height: plotH,
      fill: TREND_GAP }));
    if (x2 - x1 >= 48) svg.append(svgEl("text", { x: (x1 + x2) / 2, y: padT + 14, "text-anchor": "middle",
      "font-size": 11, fill: TREND_LABEL }, "수집 없음"));
  }
  _trendPath(svg, s.q, X, Y, TREND_FAINT, t, { dashed: true, dash: "10 4 2 4", width: 1.5 });   // quota reference
  for (const def of visible) _trendPath(svg, s[def.k], X, Y, def.color, t,
    { dash: def.dash, width: def.width, marker: def.marker });

  const guide = svgEl("line", { x1: 0, y1: padT, x2: 0, y2: padT + plotH, stroke: TREND_LINE, "stroke-width": 1, "stroke-dasharray": "3 3", visibility: "hidden" });
  svg.append(guide);
  // touch-action pan-y: a vertical swipe still scrolls the page, a horizontal
  // drag scrubs the chart, and a tap shows that pass
  const overlay = svgEl("rect", { x: padL, y: padT, width: plotW, height: plotH, fill: "transparent",
    style: "touch-action: pan-y" });
  svg.append(overlay);

  $("#trendChart").replaceChildren(svg);
  const disp = (_trend.byKey && _trend.byKey.get(key)) || key;
  const slot = $("#trendWatchSlot");
  if (slot && _trend.live?.series[key]) {
    const enc = _trend.live.series[key], last = _trend.live.t.length - 1;
    const q = _cpAt(enc.q, last), a = _cpAt(enc.a, last);
    slot.replaceChildren(watchButton({ year: _trend.year, term: _trend.term, key,
      label: disp, seats: q != null && a != null ? q - a : null }, "wish-mini"));
  } else if (slot) slot.replaceChildren();
  $("#trendTitle").textContent = disp + (_trend.data && _trend.data.closed ? " · 마감" : "");
  // the newest values, always visible (the tooltip needs a hover/tap)
  const last = (arr) => { for (let i = (arr || []).length - 1; i >= 0; i--) if (arr[i] != null) return arr[i]; return null; };
  const nowA = last(s.a), nowQ = last(s.q), nowE = last(s.e);
  const nowParts = [];
  if (nowA != null) nowParts.push(`신청 ${nowA}${nowQ != null ? ` / 정원 ${nowQ}` : ""}`);
  if (nowQ != null && nowA != null) nowParts.push(`여석 ${Math.max(0, nowQ - nowA)}`);
  if (nowE != null) nowParts.push(`수강 ${nowE}`);
  if ($("#trendNow")) $("#trendNow").textContent = nowParts.length
    ? `${nowParts.join(" · ")} (${fmtTsFull(t[n - 1], tz)} 기준)` : "";
  _wireTrendCourseButtons(key);
  renderTrendLegend(s, visible);
  setTrendChartVisible(true);

  const wrap = $("#trendChartWrap"), tip = $("#trendTip");
  let lastTipIdx = -1;
  const showTip = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = (ev.clientX - r.left) / r.width * W;
    const i = n <= 1 || span <= 0 ? 0 : _nearestPass(t, t0 + ((px - padL) / plotW) * span);
    if (i === lastTipIdx && !tip.classList.contains("hidden")) return;
    lastTipIdx = i;
    const gx = X(i);
    guide.setAttribute("x1", gx); guide.setAttribute("x2", gx); guide.setAttribute("visibility", "visible");
    const rows = visible.map((d) => {
      const dot = el("span", { className: "dot" }); dot.style.background = d.color;
      return el("div", { className: "tip-row" },
        el("span", {}, dot, d.name),
        el("b", {}, s[d.k][i] ?? "—"));
    });
    const tipKids = [el("div", { className: "tip-t" }, fmtTsFull(t[i], tz)), ...rows];
    if (s.q && s.q[i] != null)
      tipKids.push(el("div", { className: "tip-row" }, el("span", {}, "정원"), el("b", {}, s.q[i])));
    tip.replaceChildren(...tipKids);
    const wr = wrap.getBoundingClientRect();
    const topVal = Math.max(0, ...visible.map((d) => s[d.k][i] ?? 0));
    tip.style.left = ((gx / W) * r.width + (r.left - wr.left)) + "px";
    tip.style.top = ((Y(topVal) / H) * r.height + (r.top - wr.top)) + "px";
    tip.classList.remove("hidden");
  };
  overlay.addEventListener("pointermove", showTip);
  overlay.addEventListener("pointerdown", showTip);
  overlay.addEventListener("pointerleave", (ev) => {
    if (ev.pointerType === "touch") return;      // keep a tapped tooltip on screen
    lastTipIdx = -1;
    tip.classList.add("hidden"); guide.setAttribute("visibility", "hidden");
  });
}

// ---------- 최근 변동 (change feed) ----------
// Value of a change-point series at pass i, without decoding the whole array.
function _cpAt(enc, i) {
  if (enc == null || _isInteger(enc)) return enc ?? null;
  let v = null;
  for (let k = 0; k < enc.length && enc[k] <= i; k += 2) v = enc[k + 1];
  return v;
}
// One row per class: its NEWEST change inside the period — the step between
// two consecutive passes, not the net difference from the period's start.
// The period (`hours`; <= 0 = all of `data`) only decides how far back a
// change may lie, so a shorter period's list is always the head of a longer
// one's: the newest rows never depend on the window chosen.
// mode "open": the newest step in which 여석(정원−신청) grew to above zero;
// "all": the newest step in which 신청, 정원 or 수강 changed.
// `data` is the live window or several windows joined by joinTrendWindows.
// The array carries `from`: the start of the period.
function trendFeed(data, hours, mode) {
  const t = data.t, last = t.length - 1;
  let base = 0;                                  // last pass at or before the cutoff
  if (hours > 0) {
    const since = t[last] - hours * 3600;
    while (base < last && t[base + 1] <= since) base++;
  }
  const seats = (q, a) => (q != null && a != null ? q - a : null);
  const items = [];
  for (const [key, enc] of Object.entries(data.series)) {
    const steps = new Set();                     // passes where a metric changed
    for (const m of ["a", "q", "e"]) {
      const cp = enc[m];
      if (Array.isArray(cp)) for (let k = 0; k < cp.length; k += 2) if (cp[k] > base) steps.add(cp[k]);
    }
    const newestFirst = [...steps].sort((x, y) => y - x);
    for (const i of newestFirst) {
      const a0 = _cpAt(enc.a, i - 1), a1 = _cpAt(enc.a, i);
      const q0 = _cpAt(enc.q, i - 1), q1 = _cpAt(enc.q, i);
      const e0 = _cpAt(enc.e, i - 1), e1 = _cpAt(enc.e, i);
      const s0 = seats(q0, a0), s1 = seats(q1, a1);
      if (mode === "open") {
        if (s0 == null || s1 == null || !(s1 > s0 && s1 > 0)) continue;
      } else if (![[a0, a1], [q0, q1], [e0, e1]].some(([x, y]) => x != null && y != null && x !== y)) {
        continue;                                // a class appearing or leaving is not a change
      }
      items.push({ key, at: t[i], s0, s1, a0, a1, e0, e1,
        now: seats(_cpAt(enc.q, last), _cpAt(enc.a, last)) });
      break;
    }
  }
  items.sort((x, y) => y.at - x.at || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  items.from = t[base];
  return items;
}

// Join consecutive trend windows (oldest first) into one change-point payload
// over their concatenated time axis, so the feed can look past the live file.
// Every window re-states each class at its first pass; a value equal to the
// previous one is dropped, so a window edge is never mistaken for a change.
// A window that did not collect a metric at all carries the last value over
// (it says nothing about it); a class absent from a window that did collect
// the metric is null there, as within a single window.
function joinTrendWindows(wins) {
  const t = [], offset = [];
  for (const w of wins) { offset.push(t.length); for (const x of w.t) t.push(x); }
  const keys = new Set();
  for (const w of wins) for (const k of Object.keys(w.series)) keys.add(k);
  const series = {};
  for (const key of keys) {
    const out = {};
    for (const m of ["a", "c", "e", "q"]) {
      const cps = [];
      let last;                                   // undefined: nothing seen yet
      wins.forEach((w, wi) => {
        if (m !== "q" && w.m[m] == null) return;  // not collected: carry over
        const enc = w.series[key]?.[m];
        const put = (i, v) => { if (v !== last) { cps.push(offset[wi] + i, v); last = v; } };
        if (enc == null || _isInteger(enc)) put(0, enc ?? null);
        else for (let k = 0; k < enc.length; k += 2) put(enc[k], enc[k + 1]);
      });
      if (cps.length) out[m] = cps.length === 2 && cps[0] === 0 ? cps[1] : cps;
    }
    series[key] = out;
  }
  // which metrics each pass collected, joined the same way (the chart masks by it)
  const m = {};
  for (const k of ["a", "c", "e"]) {
    const cps = [];
    let last;
    wins.forEach((w, wi) => {
      _cpDecode(w.m?.[k] ?? 0, w.t.length).forEach((v, i) => {
        if (v !== last) { cps.push(offset[wi] + i, v); last = v; }
      });
    });
    m[k] = cps.length === 2 && cps[0] === 0 ? cps[1] : cps;
  }
  return { t, series, m, tz: wins[wins.length - 1].tz };
}
// Archive window i of the current term, shared with the chart's window cache.
const _feedWindows = new Map();                   // file name -> validated payload
async function _trendWindow(i) {
  const cached = _trend.winCache?.get(i);
  if (cached) return cached;
  const file = trendWinFile(i);
  if (!_feedWindows.has(file)) {
    // Several chunks are fetched at once; one dropped request ("Failed to
    // fetch", seen on the deployed site) must not sink the whole feed.
    let data, last;
    for (let attempt = 0; attempt < 3 && !data; attempt++) {
      if (attempt) await new Promise((ok) => setTimeout(ok, 300 * attempt));
      try {
        data = await _fetchJson("data/trend/" + file, _validateTrendData,
          { label: "trend", source: `trend ${file}` });
      } catch (e) { last = e; }
    }
    if (!data) throw last;
    _feedWindows.set(file, data);
  }
  return _feedWindows.get(file);
}
// The payload the feed reads for a period: the live window alone when it
// reaches back far enough, else the live window joined with just enough
// archive windows (all of them for the whole semester, hours <= 0).
let _feedJoined = null;                           // { key, data }
async function feedData(hours) {
  const live = _trend.live;
  const since = hours > 0 ? live.t[live.t.length - 1] - hours * 3600 : -Infinity;
  if (live.t[0] <= since) return live;
  const key = `${_trend.file}|${hours}|${live.t[live.t.length - 1]}`;
  if (_feedJoined?.key === key) return _feedJoined.data;
  const wins = [live];
  const starts = _trend.archiveStarts;
  if (starts || hours <= 0) {
    // The index says where each chunk starts, so the chunks the period needs
    // (from the newest one starting at or before `since`) are known up front
    // and fetched together; one round trip instead of one per chunk.
    let first = 0;
    if (hours > 0) for (let i = starts.length - 1; i >= 0; i--) if (starts[i] <= since) { first = i; break; }
    const need = Array.from({ length: _trend.archives - first }, (_, k) => _trendWindow(first + k));
    wins.unshift(...await Promise.all(need));
  } else {                                        // no start times: walk back one by one
    for (let i = _trend.archives - 1; i >= 0 && wins[0].t[0] > since; i--)
      wins.unshift(await _trendWindow(i));
  }
  const data = wins.length === 1 ? live : joinTrendWindows(wins);
  _feedJoined = { key, data };
  return data;
}
const TREND_FEED_PAGE = 50;
let _feedShown = TREND_FEED_PAGE;                 // rows on screen; "더 보기" adds a page
let _feedRender = 0;                              // newest render wins
async function renderTrendFeed(e) {
  const box = $("#trendFeed"); if (!box) return;
  const live = _trend.live;
  box.classList.toggle("hidden", !live);
  if (!live) return;
  const more = e === "more";
  if (!more) _feedShown = TREND_FEED_PAGE;         // new period/mode/term: back to one page
  const token = ++_feedRender;
  const mode = $("#trendFeedMode").value, hours = Number($("#trendFeedHours").value);
  const meta = $("#trendFeedMeta"), moreBtn = $("#trendFeedMore");
  let data;
  if (!more) {
    meta.textContent = "불러오는 중…";
    moreBtn?.classList.add("hidden");
  }
  try {
    data = await feedData(hours);
  } catch (err) {
    if (token !== _feedRender) return;
    console.warn(`change feed: ${err.message}`);
    meta.textContent = "이전 구간 데이터를 불러오지 못했습니다.";
    $("#trendFeedList").replaceChildren();
    return;
  }
  if (token !== _feedRender) return;               // a newer selection took over
  const items = trendFeed(data, hours, mode);
  const tz = data.tz || TREND_TZ, t = data.t;
  const shown = Math.min(_feedShown, items.length);
  meta.textContent = `${items.length.toLocaleString()}개 강좌 · `
    + `${fmtTsFull(items.from, tz)} ~ ${fmtTsFull(t[t.length - 1], tz)}`
    + (items.length > shown ? ` · ${shown.toLocaleString()}개 표시` : "");
  const list = $("#trendFeedList");
  const arrow = (from, to) => (from == null || from === to ? `${to ?? "—"}` : `${from} → ${to}`);
  const byKey = new Map(_trend.classes.map((c) => [c.key, c]));
  const times = _trend.year ? await trendTimesFor(_trend.year, _trend.term) : new Map();
  if (token !== _feedRender) return;
  const start = more ? list.querySelectorAll("li:not(.tf-empty)").length : 0;
  if (!more) list.replaceChildren();
  for (const it of items.slice(start, shown)) {
    const c = byKey.get(it.key);
    const btn = el("button", { type: "button", className: "tf-name", title: "인원 추이 보기",
      onclick: () => {
        if (!c) return;
        pickTrendClass(c);
        $("#trendChartWrap")?.scrollIntoView({ block: "center" });
      } }, c ? c.label : it.key);
    const when = times.get(it.key);
    list.append(el("li", {}, btn,
      ...(when ? [el("span", { className: "tf-when" }, when)] : []),
      el("span", { className: "tf-seat" + (it.s1 > 0 ? " open" : "") }, `여석 ${arrow(it.s0, it.s1)}`
        + (it.now != null && it.now !== it.s1 ? ` · 현재 ${it.now}` : "")),
      el("span", { className: "tf-num" }, `신청 ${arrow(it.a0, it.a1)} · 수강 ${arrow(it.e0, it.e1)}`),
      el("time", { className: "tf-at", dateTime: new Date(it.at * 1000).toISOString() },
        fmtTsFull(it.at, tz))));
  }
  if (!items.length)
    list.append(el("li", { className: "tf-empty" },
      mode === "open" ? "이 기간에 여석이 생긴 강좌가 없습니다." : "이 기간에 인원이 바뀐 강좌가 없습니다."));
  if (moreBtn) {
    const left = items.length - shown;
    moreBtn.classList.toggle("hidden", left <= 0);
    moreBtn.textContent = `${Math.min(TREND_FEED_PAGE, left)}개 더 보기 (남은 ${left.toLocaleString()}개)`;
  }
}

function renderTrendLegend(s, visible) {
  const lg = $("#trendLegend"); lg.replaceChildren();
  const add = (color, name, dash = "", marker = null, width = 2) => {
    const sw = svgEl("svg", { class: "dot", viewBox: "0 0 24 12", "aria-hidden": "true", focusable: "false" },
      svgEl("line", { x1: 1, y1: 6, x2: 23, y2: 6, stroke: color, "stroke-width": width,
        "stroke-dasharray": dash, "stroke-linecap": "round" }),
      ...(marker ? [_trendMarker(marker, 12, 6, color)] : []));
    lg.append(el("span", { className: "lg" }, sw, name));
  };
  (visible || TREND_SERIES).forEach((d) => add(d.color, d.name, d.dash, d.marker, d.width));
  if (s.q && s.q.some((v) => v != null)) add(TREND_FAINT, "정원", "6 3 2 3", null, 1.5);
}

// ---------- 졸업요건 (graduation audit) ----------
const GRAD_AREA_KEY = "snu_grad_gyarea";    // {sbjt_cd: areaKey} manual 교양-area overrides
const GRAD_STATE_KEY = "snu_grad_state";    // {picks:{semKey:sheetId}, list:[{type,major,year}], eng:{idx:bool}}
const _gradReqCache = {};   // 전필 set by batch-year
let _gradAreaOv = _gradLoad(GRAD_AREA_KEY, {});
let _gradState = _gradLoad(GRAD_STATE_KEY, { picks: {}, list: null, eng: {} });
if (!_isRecord(_gradAreaOv)) _gradAreaOv = {};
if (!_isRecord(_gradState)) _gradState = { picks: {}, list: null, eng: {} };
if (!_isRecord(_gradState.picks)) _gradState.picks = {};
if (_gradState.list != null) {
  _gradState.list = Array.isArray(_gradState.list)
    ? _gradState.list.filter((e) => _isRecord(e) && _isString(e.type) && _isString(e.major))
    : null;
}
if (!_isRecord(_gradState.eng)) _gradState.eng = {};
if (!_isRecord(_gradState.tepsExempt)) _gradState.tepsExempt = {};
delete _gradState.sheets;   // drop legacy flat selection → blank start (spec §4)
function _gradLoad(k, dflt) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? dflt; } catch { return dflt; } }
function _gradSave(k, v) { _storeWrite(k, v); _emitAccountChange(); }
function _loadGradIndex() {
  return _cachedJson("gradIndex", "data/grad_req/index.json", _validateGradIndex, {
    label: "graduation index", fallback: () => [], log: "error",
  });
}
function _loadGradSpec(file) {
  return _cachedJson(`gradSpec:${file}`, "data/grad_req/" + file, _validateGradSpec, {
    label: "graduation spec", source: `graduation spec ${file}`, fallback: null,
  });
}
// 단일 소스(full granularity): 코드 접두사 규칙 + 예외 목록. 교양 강좌 → 세부영역.
function _loadAreaCodes() {
  return _cachedJson("areaCodes", "data/grad_req/gyo/area_codes.json", _validateAreaCodes, {
    label: "area codes", fallback: _emptyAreaCodes,
  });
}
// 전공 코드 개편(renumber) 대응: sbjt_cd → canonical(동일교과목). 전필 매칭 시 양쪽 정규화.
function _loadCodeEquiv() {
  return _cachedJson("codeEquiv", "data/grad_req/code_equiv.json", _validateCodeEquiv, {
    label: "code equivalence", fallback: () => ({}),
  });
}
// 단대/학부 교양 어댑터(self-contained): 세부영역 → 버킷 할당 + 최저학점.
function _loadGyo(id) {
  if (!id || !_safeJsonFile(`${id}.json`)) return Promise.resolve(null);
  return _cachedJson(`gyo:${id}`, "data/grad_req/gyo/" + id + ".json", _validateGyo, {
    label: "general-education rules", source: `general-education rules ${id}`, fallback: null,
  });
}
// the chosen subset of timetables the audit runs against (NOT all sheets; managed on this
// page only — adding/removing here never touches the real sheet list).
function _gradSelectedIds() {
  // ids the audit runs against: one picked sheet per selected semester (spec §5).
  // Dangling picks (sheet deleted) are filtered out; no active-sheet fallback.
  return Object.values(_gradState.picks).filter((id) => meta.ids.includes(id));
}
function _gradTaken(ids) {                   // union of chosen sheets, deduped by classKey
  const seen = new Set(), out = [];
  for (const id of ids)
    for (const c of (id === activeId() ? timetable : _readSheet(id))) {
      if (c.removed) continue;
      const k = classKey(c); if (!seen.has(k)) { seen.add(k); out.push(c); }
    }
  return out;
}
// Department / college matching helpers: exact match for full names ending in 과/부/전공
// (prevents '화학부'→'응용생물화학부', '의학과'→'수의학과'/'치의학과', '국어교육과'→'외국어교육과'),
// substring match for short stems ('컴퓨터공학', '수리과학', '통계', '전기').
function _deptMatches(dept, pat) {
  const d = (dept || "").trim(), p = (pat || "").trim();
  if (!d || !p) return false;
  if (d === p) return true;
  if (/(과|부|전공)$/.test(p)) return false;
  return d.includes(p);
}
const _DEPT_TO_COLLEGE = Object.freeze((() => {
  const byCol = {
    "간호대학": ["간호학과"],
    "경영대학": ["경영학과"],
    "공과대학": ["건설환경공학부", "건설환경도시공학부", "건축학과", "기계공학부", "산업공학과",
      "에너지자원공학과", "원자핵공학과", "재료공학부", "전기·정보공학부", "조선해양공학과",
      "컴퓨터공학부", "항공우주공학과", "협동과정 기술경영·경제·정책전공", "화학생물공학부"],
    "농업생명과학대학": ["농경제사회학부", "농림생물자원학부", "바이오시스템·소재학부", "산림과학부",
      "스마트시스템과학과", "식물생산과학부", "식품·동물생명공학부", "응용생물화학부", "조경·지역시스템공학부"],
    "미술대학": ["공예과", "동양화과", "디자인과", "서양화과", "조소과"],
    "사범대학": ["교육학과", "교직연합전공 통합사회", "국어교육과", "독어교육과", "물리교육과",
      "불어교육과", "사회교육과", "생물교육과", "수학교육과", "역사교육과", "영어교육과",
      "윤리교육과", "융합학습과학전공", "지구과학교육과", "지리교육과", "체육교육과", "화학교육과"],
    "사회과학대학": ["경제학부", "사회복지학과", "사회학과", "심리학과", "언론정보학과",
      "인류학과", "정치외교학부", "지리학과", "협동과정  여성학전공"],
    "생활과학대학": ["소비자아동학부", "소비자학과", "아동가족학과", "식품영양학과", "의류학과"],
    "수의과대학": ["수의예과", "수의학과"],
    "약학대학": ["약학과", "제약학과"],
    "음악대학": ["관현악과", "국악과", "성악과", "음악학과", "작곡과", "피아노과"],
    "의과대학": ["의예과", "의학과"],
    "인문대학": ["고고미술사학과", "국사학과", "국어국문학과", "노어노문학과", "독어독문학과",
      "동양사학과", "미학과", "불어불문학과", "서양사학과", "서어서문학과", "아시아언어문명학부",
      "언어학과", "역사학부", "영어영문학과", "종교학과", "중어중문학과", "철학과",
      "협동과정  비교문학전공", "협동과정  서양고전학전공"],
    "자연과학대학": ["과학학과", "뇌인지과학과", "물리·천문학부", "생명과학부", "수리과학부",
      "지구환경과학부", "통계학과", "화학부"],
    "첨단융합학부": ["첨단융합학부"],
    "치의학대학원": ["치의학과"],
    "학부대학": ["자유전공학부", "연합전공 계산과학", "연합전공 과학기술의학", "연합전공 글로벌환경경영학",
      "연계전공 러시아학", "연계전공 유럽지역학", "연계전공 일본학"],
  };
  const m = {};
  for (const [col, ds] of Object.entries(byCol)) for (const d of ds) m[d] = col;
  return m;
})());
const _PREFIX_TO_COLLEGE = [
  ["251.", "경영대학"], ["M1338.", "경영대학"], ["M2171.", "경영대학"],
  ["400.", "공과대학"], ["M2177.", "공과대학"],
  ["M2175.", "약학대학"], ["370.", "약학대학"], ["372.", "약학대학"], ["376.", "약학대학"],
  ["M1744.", "수의과대학"], ["552.", "수의과대학"], ["552P.", "수의과대학"], ["M2180.", "수의과대학"], ["M2606.", "수의과대학"],
  ["M1991.", "간호대학"], ["811.", "간호대학"], ["M2186.", "간호대학"],
  ["M3632.", "첨단융합학부"], ["M3633.", "첨단융합학부"], ["M3634.", "첨단융합학부"], ["M3635.", "첨단융합학부"],
  ["M3636.", "첨단융합학부"], ["M3637.", "첨단융합학부"], ["M3638.", "첨단융합학부"], ["M3639.", "첨단융합학부"],
  ["991.", "학부대학"], ["M2199.", "학부대학"],
];
function _rowCollege(r) {
  if (r.college) return r.college;
  const d = (r.dept ?? r.department ?? "").trim();
  if (d && _DEPT_TO_COLLEGE[d]) return _DEPT_TO_COLLEGE[d];
  const cd = String(r.sbjt_cd || "");
  for (const [p, col] of _PREFIX_TO_COLLEGE) if (cd.startsWith(p)) return col;
  return "";
}
function _matchesDeptRule(r, rule) {
  if (!rule) return false;
  const d = r.dept ?? r.department ?? "";
  if ((rule.departments || []).some((x) => _deptMatches(d, x))) return true;
  const cd = String(r.sbjt_cd || "");
  if ((rule.code_prefixes || []).some((p) => cd.startsWith(p))) return true;
  if ((rule.colleges || []).length && rule.colleges.includes(_rowCollege(r))) return true;
  return false;
}
// the 전공필수 set: dept courses classified 전필 across the batch year's terms
async function _gradRequired(spec, year) {
  const ck = spec.id + "|" + year;            // key by dept-spec too: same year, different major
  if (_gradReqCache[ck]) return _gradReqCache[ck];
  const want = spec.major_required_match || { departments: [], classifications: [] }, map = new Map();
  try {
    const ix = await dataIndex();
    for (const t of (ix.terms || []).filter((t) => String(t.year) === String(year)))
      for (const c of await termRows(t.year, t.term)) {
        const cls = c.classification || [];
        if (cls.includes("학사") && _matchesDeptRule(c, want) && want.classifications.some((x) => cls.includes(x)))
          map.set(c.sbjt_cd, { name: c.name, code: c.sbjt_cd, credits: Number(c.credits) || 0 });
      }
  } catch { /* offline: fall back to the known list */ }
  if (!map.size) (spec.major_required_known || []).forEach((c) => map.set(c.code, c));
  _gradReqCache[ck] = [...map.values()];
  return _gradReqCache[ck];
}
function _gradBar(label, have, need, unit, okOverride = null, warnHint = "") {
  const creditOk = have >= need;
  const ok = okOverride == null ? creditOk : (creditOk && !!okOverride);
  const partial = creditOk && !ok;
  const pct = need ? Math.min(100, Math.round(have / need * 100)) : 100;
  return el("div", { className: "grad-card" + (ok ? " ok" : (partial ? " partial" : "")) },
    el("div", { className: "gc-top" },
      el("span", { className: "gc-label" }, label),
      el("span", { className: "gc-num" }, `${have} / ${need}${unit || ""}`)),
    el("div", { className: "gc-track" }, el("div", { className: "gc-fill", style: `width:${pct}%` })),
    ...(partial && warnHint ? [el("div", { className: "gc-sub" }, warnHint)] : []));
}
// ----- 전공 구성(major list): entries typed 주전공/복수전공/부전공. Track auto-derived. -----
const GRAD_TYPE_LABEL = { main: "주전공", double: "복수전공", minor: "부전공", union: "연합·연계전공" };
const _GRAD_INTER_RE = /(연합전공|연계전공)$/;            // 연합·연계전공 식별: major 명 접미사
const _gradIsInter = (m) => _GRAD_INTER_RE.test(m || "");
const GRAD_PENDING_YEARS = ["2027"];   // 학번 드롭다운에는 등록하되, 요건 확정 전이라 선택 시 공백 유지
function _gradPublishedYears(idx, major) {
  return idx.filter((e) => e.major === major).map((e) => String(e.batch)).sort().reverse();
}
function _gradYears(idx, major) {
  const pub = _gradPublishedYears(idx, major);
  return pub.length ? [...new Set([...GRAD_PENDING_YEARS, ...pub])].sort().reverse() : [];
}
function _gradDefaultYear(idx, major) {
  return _gradPublishedYears(idx, major)[0] || _gradYears(idx, major)[0] || "";
}
function _gradTrackKey(entry, list) {           // entry type + composition -> track key
  if (entry.type === "double") return "double";
  if (entry.type === "minor") return "minor";
  if (entry.type === "union") return "double";   // 연합·연계 = 제2전공 → spec track key "double"
  // 주전공: 복수전공 또는 연합전공(제2전공급) 있으면 다전공(multi); 부전공·연계전공만이면 심화(single)
  const hasMajor2 = list.some((e) => e.type === "double" || (e.type === "union" && /연합전공$/.test(e.major)));
  return hasMajor2 ? "multi" : "single";
}
function _gradTrackOf(spec, entry, list) {
  const key = _gradTrackKey(entry, list);
  return (spec.tracks || []).find((t) => t.key === key)
    || (spec.tracks || []).find((t) => t.key === "single") || (spec.tracks || [])[0]
    || { key, name: "전공", major_min_credits: spec.major_min_credits, general: true, select_min: 0 };
}
function _gradResolveList(idx, majors) {
  const dept = majors.filter((m) => !_gradIsInter(m));     // 주/복수/부전공 = 일반학과만
  const inter = majors.filter((m) => _gradIsInter(m));     // 연합·연계전공 슬롯 = interdept만
  let list = Array.isArray(_gradState.list)
    ? _gradState.list.filter((e) => majors.includes(e.major) || (e.type === "main" && !e.major)) : [];
  // 슬롯-풀 정합: union 항목은 반드시 interdept, 그 외(main/double/minor)는 일반학과
  list = list.filter((e) => e.type === "union" ? inter.includes(e.major)
    : dept.includes(e.major) || (e.type === "main" && !e.major));
  if (!list.some((e) => e.type === "main"))
    list.unshift({ type: "main", major: "", year: "" });   // ask, never guess a major
  // exactly one main: extra mains -> drop
  let seenMain = false;
  list = list.filter((e) => e.type !== "main" || (!seenMain && (seenMain = true)));
  list.forEach((e) => { const ys = _gradYears(idx, e.major); if (!ys.includes(String(e.year))) e.year = _gradDefaultYear(idx, e.major); });
  _gradState.list = list;
}
function _renderGradList(idx, majors, okByIdx) {
  const box = $("#gradMajorList"); if (!box) return;
  okByIdx = okByIdx || {};
  const dept = majors.filter((m) => !_gradIsInter(m));
  const inter = majors.filter((m) => _gradIsInter(m));
  const save = () => { _gradSave(GRAD_STATE_KEY, _gradState); renderGrad(); };
  const rows = _gradState.list.map((e, i) => {
    const pool = e.type === "union" ? inter : dept;       // 슬롯 유형별 선택 가능 전공 풀
    const years = _gradYears(idx, e.major);
    const mSel = el("select", { className: "gm-major",
      onchange: (ev) => { e.major = ev.target.value; e.year = _gradDefaultYear(idx, e.major); save(); } },
      el("option", { value: "" }, "전공 선택"),
      ...pool.map((m) => el("option", { value: m }, m)));
    mSel.value = e.major;
    const ySel = el("select", { className: "gm-year", disabled: !e.major,
      onchange: (ev) => { e.year = ev.target.value; save(); } },
      ...(e.major ? [] : [el("option", { value: "" }, "학번")]),
      ...years.map((y) => el("option", { value: y }, `${y}학번`)));
    ySel.value = String(e.year);
    const met = okByIdx[i];
    const markState = met === true ? "ok" : met === false ? "no" : "";
    const markIcon = met === true ? "circleCheck" : met === false ? "circleX" : "circleMinus";
    const markLabel = met === true ? "충족" : met === false ? "미충족" : "미판정";
    const mark = el("span", { className: "gm-mark " + markState, role: "img", "aria-label": markLabel },
      icon(markIcon, "is-sm"));
    const label = e.type === "union"
      ? (e.major.endsWith("연합전공") ? "연합전공" : "연계전공")    // 슬롯 칩은 실제 분류 표기
      : (GRAD_TYPE_LABEL[e.type] || e.type);
    const head = [mark, el("span", { className: "gm-type gm-" + e.type }, label)];
    if (e.type !== "main")
      head.push(el("button", { type: "button", className: "gm-del", title: "제외", "aria-label": `${e.major || label} 제외`,
        onclick: () => { _gradState.list.splice(i, 1); save(); } }, icon("close", "is-sm")));
    return el("div", { className: "gm-row" }, el("span", { className: "gm-head" }, ...head), mSel, ySel);
  });
  const addBtn = (type, label, pool) => el("button", { type: "button", className: "gm-add",
    onclick: () => { _gradState.list.push({ type, major: pool[0], year: _gradDefaultYear(idx, pool[0]) }); save(); } },
    icon("plus", "is-sm"), label);
  box.replaceChildren(...rows, el("div", { className: "gm-adds" },
    addBtn("double", "복수전공", dept), addBtn("minor", "부전공", dept),
    inter.length ? addBtn("union", "연합·연계전공", inter) : document.createTextNode("")));
  _gradFitRows();
  if (!_gradFitObs && window.ResizeObserver) {      // one observer; re-fit only when the width changes
    let lastW = box.clientWidth;
    _gradFitObs = new ResizeObserver(() => {
      if (box.clientWidth === lastW) return;
      lastW = box.clientWidth; _gradFitRows();
    });
    _gradFitObs.observe(box);
  }
  if (!_gradFitFonts && document.fonts?.ready) {    // web fonts widen the rows without changing the box width
    _gradFitFonts = true;
    document.fonts.ready.then(_gradFitRows);
  }
}
let _gradFitObs = null, _gradFitFonts = false;
// a row that cannot hold [type, major, year] on one line stacks into three lines (measured, not a breakpoint)
function _gradFitRows() {
  document.querySelectorAll("#gradMajorList .gm-row").forEach((r) => {
    r.classList.remove("gm-stack");
    if (r.scrollWidth > r.clientWidth) r.classList.add("gm-stack");
  });
}
// write one pick (semKey → sheetId), persist, re-audit
function _gradSetPick(sem, id) { _gradState.picks[sem] = id; _gradSave(GRAD_STATE_KEY, _gradState); renderGrad(); }
function _gradDropPick(sem) { delete _gradState.picks[sem]; _gradSave(GRAD_STATE_KEY, _gradState); renderGrad(); }
function _renderGradSheets() {
  const box = $("#gradSheetPick"); if (!box) return;
  const picks = _gradState.picks;
  // prune dangling picks (picked sheet deleted) so its semester is re-addable (spec §6, §8)
  for (const s of Object.keys(picks))
    if (!meta.ids.includes(picks[s])) delete picks[s];

  const byRank = (a, b) => semRankKey(b) - semRankKey(a);   // newest semester first
  const semsWithSheets = (excludePicked) => {
    const set = new Set();
    for (const id of meta.ids) { const s = meta.sems[id]; if (s) set.add(s); }
    let keys = [...set];
    if (excludePicked) keys = keys.filter((s) => !(s in picks));
    return keys.sort(byRank);
  };
  const label = (id) => `${meta.names[id] || "시간표"} (${meta.counts[id] ?? 0})`;

  const rows = Object.keys(picks).sort(byRank).map((sem) => {
    const inSem = meta.ids.filter((id) => meta.sems[id] === sem);
    const pick = el("select", { className: "gs-pick",
      onchange: (e) => _gradSetPick(sem, Number(e.target.value)) },
      ...inSem.map((id) => el("option", { value: String(id) }, label(id))));
    pick.value = String(picks[sem]);
    return el("div", { className: "gsheet-row" },
      el("span", { className: "gs-sem" }, semLabel(sem)),
      pick,
      el("button", { type: "button", className: "gs-del", title: "목록에서 제외", "aria-label": `${semLabel(sem)} 목록에서 제외`,
        onclick: () => _gradDropPick(sem) }, icon("close", "is-sm")));
  });

  const addable = semsWithSheets(true);
  if (addable.length)
    rows.push(el("select", { className: "gsheet-add", "aria-label": "학기 추가",
      onchange: (e) => { const s = e.target.value; if (s) _gradSetPick(s, meta.ids.find((id) => meta.sems[id] === s)); } },
      el("option", { value: "" }, "학기 추가"),
      ...addable.map((s) => el("option", { value: s }, semLabel(s)))));
  else if (!semsWithSheets(false).length)
    rows.push(el("div", { className: "grad-note" }, "시간표를 먼저 만드세요"));

  box.replaceChildren(...rows);
}
// Spec notes mix student guidance with authoring notes (file names, encoding
// remarks, scrape logs). Show the clean ones, fold the rest, and surface a
// spec built on assumed baselines as a visible caveat.
const _GRAD_ASSUMED = /BASELINE-ASSUMED|baseline 추정|공통 추론/;
const _GRAD_AUTHORING = /미인코딩|Read 시|curl|_scrape|JS-render|GNUBOARD|WordPress|HTTP|0 tables|본 spec|인코딩|major_|required|_match|파생|kBoard|\.md\b|FIX\(|스펙|spec|\b[a-z][a-z_]*_\d{4}\b|어댑터|set\b|\[표\d|external_recognition|deptless|select_min|\bpool\b|baseline|카탈로그|근사|\bmath\b|prefix|track\b|\bmin\b|data grade|출처검증|schema|NOTE|coarse|recog|앱 /i;
function gradNotesBlock(notes) {
  const shown = [], folded = [];
  let assumed = false;
  for (const n of notes || []) {
    if (_GRAD_ASSUMED.test(n)) { assumed = true; folded.push(n); }
    else if (_GRAD_AUTHORING.test(n)) folded.push(n);
    else shown.push(n);
  }
  const out = [];
  if (assumed) out.push(el("div", { className: "grad-note grad-assumed" },
    icon("warning", "is-sm"),
    el("span", {}, "이 학과의 일부 요건은 학과 공지에서 확인하지 못해 단과대 공통 기준으로 추정했습니다. 학과에 확인하세요.")));
  shown.forEach((n) => out.push(el("div", { className: "grad-note" }, "· " + n)));
  if (folded.length) out.push(el("details", { className: "grad-dev" },
    el("summary", {}, `데이터 작성 메모 ${folded.length}개`),
    ...folded.map((n) => el("div", { className: "grad-note" }, "· " + n))));
  return out;
}
// 졸업요건 -> 시간표: search the timetable's semester for a course code
function findCourseInTimetable(code) {
  location.hash = "";
  const [y, t] = String(meta.cur || "").split("|");
  if (y && $("#year")) $("#year").value = y;
  if (t && $("#term")) $("#term").value = t;
  $("#name").value = code;
  doSearch();
  $("#name")?.scrollIntoView({ block: "center" });
}
let _gradSeq = 0;
async function renderGrad() {
  const host = $("#gradBody"); if (!host) return;
  const seq = ++_gradSeq;
  const idx = await _loadGradIndex();
  if (seq !== _gradSeq) return;
  if (!idx.length) {
    host.replaceChildren(el("div", { className: "grad-note" }, "졸업요건 데이터를 불러오지 못했습니다."));
    return;
  }
  const majors = [...new Set(idx.map((e) => e.major))].sort((a, b) => a.localeCompare(b, "ko"));
  _gradResolveList(idx, majors);
  _renderGradSheets();
  const taken = _gradTaken(_gradSelectedIds());
  let cat = new Map();
  try {
    const keys = taken.filter((c) => !c.manual).map((c) => [c.year, c.term, c.sbjt_cd, c.lt_no]);
    if (keys.length) cat = new Map((await lookupLocal(keys)).map((c) => [classKey(c), c]));
  } catch { /* offline: use stored fields */ }
  if (seq !== _gradSeq) return;
  const rows = taken.map((c) => {
    const m = cat.get(classKey(c)) || {};
    return { name: c.name, sbjt_cd: c.sbjt_cd, credits: Number(m.credits ?? c.credits ?? 0) || 0,
      cls: m.classification || c.classification || [], dept: m.department || c.dept || c.department || "",
      college: m.college || c.college || "",
      year: c.year || "", term: c.term || "", grading: m.grading || c.grading || "",
      // 강의언어: collected from 2026 2학기 on; null/undefined = unknown for that term
      lang: c.manual ? "" : (m.language ?? null) };
  });
  const areaCodes = await _loadAreaCodes();
  const codeEquiv = await _loadCodeEquiv();
  if (seq !== _gradSeq) return;
  const blocks = [], okByIdx = {};
  for (let i = 0; i < _gradState.list.length; i++) {
    const entry = _gradState.list[i];
    const ie = idx.find((x) => x.major === entry.major && String(x.batch) === String(entry.year));
    if (!ie) continue;
    const spec = await _loadGradSpec(ie.file);
    if (seq !== _gradSeq) return;
    if (!spec) continue;
    const track = _gradTrackOf(spec, entry, _gradState.list);
    const required = await _gradRequired(spec, entry.year);
    const ruleset = await _loadGyo(spec.general);
    if (seq !== _gradSeq) return;
    const r = _gradAuditBlock(spec, track, rows, required, entry, i, ruleset, areaCodes, codeEquiv);
    okByIdx[i] = r.ok; blocks.push(r.node);
  }
  if (seq !== _gradSeq) return;
  _renderGradList(idx, majors, okByIdx);
  const noMajor = _gradState.list.some((e) => e.type === "main" && !e.major);
  const hasPending = _gradState.list.some((e) => e.major && GRAD_PENDING_YEARS.includes(String(e.year)));
  host.replaceChildren(...(blocks.length ? blocks
    : hasPending ? []
    : [el("div", { className: "grad-note" },
      noMajor ? "주전공과 학번을 선택하면 계산합니다." : "전공을 추가하세요.")]));
}
// 학부 학과명 → 대학원 통합 개설 학과명 매핑 (카탈로그 기준)
const _GRAD_DEPT_ALIASES = {
  "역사학부": ["국사학과", "동양사학과", "서양사학과"],
  "작곡과": ["음악과"], "음악학과": ["음악과"], "피아노과": ["음악과"], "성악과": ["음악과"], "관현악과": ["음악과"], "국악과": ["음악과"],
  "동양화과": ["미술학과"], "서양화과": ["미술학과"], "조소과": ["미술학과"],
  "물리교육과": ["과학교육과"], "화학교육과": ["과학교육과"], "생물교육과": ["과학교육과"], "지구과학교육과": ["과학교육과"],
  "영어교육과": ["외국어교육과"], "불어교육과": ["외국어교육과"], "독어교육과": ["외국어교육과"],
  "소비자아동학부": ["소비자학과", "아동가족학과"],
  "바이오시스템·소재학부": ["바이오시스템공학과"],
  "에너지자원공학과": ["에너지시스템공학부"], "원자핵공학과": ["에너지시스템공학부"],
  "식물생산과학부": ["농생명공학부"], "응용생물화학부": ["농생명공학부"], "식품·동물생명공학부": ["농생명공학부"],
  "산림과학부": ["농림생물자원학부"],
  "조경·지역시스템공학부": ["생태조경·지역시스템공학부"],
};
function _gradAuditBlock(spec, track, rows, required, entry, blkIdx, ruleset, areaCodes, codeEquiv) {
  const canon = (c) => (codeEquiv || {})[c] || c;   // 코드 개편 정규화: 동일교과목은 같은 canonical로
  const suri = spec.suri || { seq: [], combined: null };
  const suriCodes = new Set([...(suri.seq || []).map((x) => x.code), ...(suri.combined ? [suri.combined.code] : [])]);

  const isStat = (r) => _matchesDeptRule(r, spec.major_required_match) || _matchesDeptRule(r, spec.major_select_match);
  const hasCls = (r, t) => (r.cls || []).includes(t);
  const isGradCourse = (r) => (r.cls || []).some((t) => GRAD_LEVELS.includes(t));
  const isDoctorOnly = (r) => hasCls(r, "박사") && !hasCls(r, "석사") && !hasCls(r, "석박사통합");
  const isThesis = (r) => hasCls(r, "논문");
  const gp = spec.grad_course_policy || {};
  const gradMinGrade = gp.min_grade ?? 3;
  const admitYr = Number(entry?.year);
  const estGradeOf = (r) => {
    const cy = Number(r.year);
    return Number.isFinite(admitYr) && admitYr > 2000 && Number.isFinite(cy) && cy > 2000
      ? cy - admitYr + 1 : null;
  };
  const ownGradDepts = new Set([
    ...(spec.major_select_match?.departments || []),
    ...(spec.major_required_match?.departments || []),
    ...(gp.depts || []),
  ]);
  for (const d of [...ownGradDepts]) for (const a of _GRAD_DEPT_ALIASES[d] || []) ownGradDepts.add(a);
  if (spec.major) for (const a of _GRAD_DEPT_ALIASES[spec.major] || []) ownGradDepts.add(a);
  const isGradOwnDept = (r) => isStat(r)
    || [...ownGradDepts].some((d) => _deptMatches(r.dept, d))
    || ((gp.colleges || []).length > 0 && (gp.colleges || []).includes(_rowCollege(r)));

  // 학칙 제80조① + 교무처 수강신청 안내: 1·2학년(또는 작물생명과학 3학년 이하) 대학원 과목 수강분은 학사 졸업사정 유효학점 미산입
  const gradUnderage = [];
  const validRows = [];
  for (const r of rows) {
    if (isGradCourse(r)) {
      const g = estGradeOf(r);
      if (g != null && g < gradMinGrade) {
        gradUnderage.push({ row: r, reason: gradMinGrade > 3
          ? `${gradMinGrade}학년 이상만 인정 (${g}학년 추정 수강분)`
          : `1·2학년 수강분 — 학사 졸업학점 미산입 (${gradMinGrade}학년 이상 인정)` });
        continue;
      }
    }
    validRows.push(r);
  }

  const er = spec.external_recognition || {};
  const recogCodes = new Set((er.courses || []).map((c) => canon(c.code)));
  const recogPrefix = er.code_prefixes || [];
  const recogColl = er.colleges || [];
  const recogDepts = er.depts || [];
  const recogAnyDept = er.any_dept === true;                          // 타과 전선/전필 전부 인정(상한은 track.recog_max)
  const isRecog = (r) => {
    if (isStat(r)) return false;                                      // own major handled by isStat path (no double-count)
    const code = canon(r.sbjt_cd);
    if (recogCodes.has(code)) return true;                            // designated course — any classification
    if (recogPrefix.some((p) => code.startsWith(p))) return true;     // 공대공통 prefix — any classification
    const isMajorCourse = hasCls(r, "전선") || hasCls(r, "전필") || hasCls(r, "대학원");
    if (recogAnyDept && isMajorCourse) return true;                   // any other dept's 전공 course
    if (recogColl.includes(_rowCollege(r)) && isMajorCourse) return true;  // college 전공 course (2020~2025 fallback)
    if (recogDepts.some((x) => _deptMatches(r.dept, x)) && isMajorCourse) return true;
    return false;
  };
  const _takenCanon = new Set(validRows.map((r) => canon(r.sbjt_cd)));   // 수강 코드 정규화 (미산입 대학원 과목 제외)
  const takenCodes = { has: (code) => !!code && _takenCanon.has(canon(code)) };   // 전필 매칭 시 required 코드도 canon → 개편 전/후 코드 호환
  const _normTitle = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();
  const _takenTitles = new Set(validRows.map((r) => _normTitle(r.name)).filter(Boolean));
  const isCourseTaken = (c) => (c.code ? takenCodes.has(c.code) : !!(c.name && _takenTitles.has(_normTitle(c.name))));

  // 수리통계: 주전공·복수전공은 1+2 필수(M1399 불가), 부전공만 M1399로 대체 가능
  const hasBothSeq = (suri.seq || []).length > 0 && (suri.seq || []).every((x) => takenCodes.has(x.code));
  const hasCombined = suri.combined ? takenCodes.has(suri.combined.code) : false;
  const suriDone = track.suri_sub ? (hasBothSeq || hasCombined) : hasBothSeq;
  const suriIllegal = !track.suri_sub && hasCombined;
  const hasSuriReq = (suri.seq || []).length > 0;

  const totalCr = validRows.reduce((s, r) => s + r.credits, 0);
  const reqBase = required.filter((c) => c.code && !suriCodes.has(c.code));   // 코드 없는 항목(이름만) 제외; 수리통계는 아래에서 트랙별로 처리
  const reqBaseTaken = reqBase.filter((c) => takenCodes.has(c.code));
  // 부전공: 수리통계는 1과목(대체 가능). 주전공·복수전공: 수리통계 1·2 = 2과목 별도.
  const suriCount = track.suri_sub ? 1 : (suri.seq || []).length;
  const suriDoneN = track.suri_sub ? (suriDone ? 1 : 0) : (suri.seq || []).filter((x) => takenCodes.has(x.code)).length;

  // 전공필수 set is TRACK-DEPENDENT. Prefer spec track.required (explicit list / N-of-M pool);
  // else fall back to catalog-derived set (+수리통계 rule). reqCreditsFixed = 전공필수 고정 학점.
  // Also collect canonical codes fulfilling explicit required slots (reqMatchedCodes) so
  // external/cross-dept required courses (e.g. HST 공학개론, CSE 공대공통) are counted ONCE
  // as 전공필수 and NEVER double-counted into 전공선택 / 타과 인정 전공선택.
  const chkItems = [];
  const reqMatchedCodes = new Set();
  const reqMatchedNames = new Set();
  const isReqMatched = (r) => reqMatchedCodes.has(canon(r.sbjt_cd)) || reqMatchedNames.has(_normTitle(r.name));
  let reqTotalN, reqDoneN, reqCreditsFixed;
  const tr = track.required;
  const fixedAll = (tr && tr.all) || [];
  const groupList = [];
  if (tr && tr.groups) groupList.push(...tr.groups);
  if (tr && tr.choose) groupList.push(...tr.choose);   // 'choose' = 기존 biz 스키마의 택N 그룹(동의어)
  if (tr && tr.pool) groupList.push({ label: tr.label, min_courses: tr.min_courses, min_credits: tr.min_credits, pool: tr.pool });
  const reqBaseCredits = reqBase.reduce((s, c) => s + (c.credits || 0), 0);
  const suriReqCredits = !hasSuriReq ? 0 : (track.suri_sub
    ? ((suri.combined && suri.combined.credits) || 3)
    : (suri.seq || []).reduce((s, x) => s + (x.credits || 3), 0));
  if (fixedAll.length || groupList.length) {
    fixedAll.forEach((c) => {
      const done = isCourseTaken(c);
      if (done) {
        if (c.code) reqMatchedCodes.add(canon(c.code));
        else if (c.name) reqMatchedNames.add(_normTitle(c.name));
      }
      chkItems.push({ label: c.name, code: c.code, done, pending: !c.code });
    });
    let gN = 0, gDone = 0, gCred = 0;
    groupList.forEach((g, gi) => {
      const pool = g.pool || [];
      const n = g.min_courses != null ? g.min_courses : pool.length;
      const matched = pool.filter((c) => isCourseTaken(c));
      const seenKeys = new Set();
      let picked = 0;
      for (const c of matched) {
        const k = c.code ? "c:" + canon(c.code) : "n:" + _normTitle(c.name);
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        if (picked >= n) continue;
        if (c.code) {
          const cc = canon(c.code);
          if (!reqMatchedCodes.has(cc)) { reqMatchedCodes.add(cc); picked++; }
        } else if (c.name) {
          const nn = _normTitle(c.name);
          if (!reqMatchedNames.has(nn)) { reqMatchedNames.add(nn); picked++; }
        }
      }
      const doneN = seenKeys.size;
      pool.forEach((c) => chkItems.push({ label: c.name, code: c.code, done: isCourseTaken(c), pending: !c.code,
        gkey: "g" + gi, group: g.label || `택${n}`, groupSize: pool.length, groupN: n }));   // gkey = 그룹별 고유키(라벨 없어도 분리)
      gN += n; gDone += Math.min(doneN, n); gCred += (g.min_credits || 0);
    });
    reqTotalN = fixedAll.length + gN;
    reqDoneN = fixedAll.filter((c) => isCourseTaken(c)).length + gDone;
    reqCreditsFixed = track.required_credits != null ? track.required_credits
      : (fixedAll.reduce((s, c) => s + (c.credits || 0), 0) + gCred);
  } else if (track.required_credits != null && !hasSuriReq) {
    // 전필 학점만 권위값(required_credits로 차감). 카탈로그/known 전필 과목은 참고용(ref, 비게이팅)으로 표시 — 학과별 택N/초과태깅 가능성 때문에 과목 수로 졸업 판정하지 않음
    reqTotalN = 0; reqDoneN = 0;
    reqCreditsFixed = track.required_credits;
    if (track.required_credits > 0)   // rc===0("없음")일 땐 참고 과목도 표시하지 않음
      reqBase.forEach((c) => chkItems.push({ label: c.name, code: c.code, done: takenCodes.has(c.code), ref: true }));
  } else {
    reqBase.forEach((c) => chkItems.push({ label: c.name, code: c.code, done: takenCodes.has(c.code) }));
    if (hasSuriReq) {
      if (track.suri_sub) chkItems.push({ label: "수리통계 1·2 또는 수리통계(대체)", code: suri.combined && suri.combined.code, done: suriDone });
      else (suri.seq || []).forEach((x) => chkItems.push({ label: x.name, code: x.code, done: takenCodes.has(x.code) }));
    }
    reqTotalN = reqBase.length + (hasSuriReq ? suriCount : 0);
    reqDoneN = reqBaseTaken.length + (hasSuriReq ? suriDoneN : 0);
    reqCreditsFixed = reqBaseCredits + suriReqCredits;
    // 카탈로그 파생 전필이 트랙 전공학점 초과(초과태깅·부전공 축소 등) → 게이팅 해제, 과목은 참고로만 표시
    if (reqCreditsFixed > track.major_min_credits) {
      chkItems.forEach((it) => { it.ref = true; });
      reqTotalN = 0; reqDoneN = 0;
    }
  }

  // Partition taken major courses disjointly:
  // 전공필수 (undergrad own-dept 전필 + explicit required) vs 전공선택 (undergrad own-dept 전선 + 대학원 과목 인정 + 타과 인정)
  const isReqRow = (r) => (!isGradCourse(r) && isStat(r) && hasCls(r, "전필")) || isReqMatched(r);
  const majorReqCr = validRows.filter(isReqRow).reduce((s, r) => s + r.credits, 0);
  const ugMajorSelRows = validRows.filter((r) => !isGradCourse(r) && isStat(r) && hasCls(r, "전선") && !isReqMatched(r));
  const ugRecogRows = validRows.filter((r) => !isGradCourse(r) && isRecog(r) && !isReqMatched(r));

  // 대학원 교과목 전공선택 인정 판정 (학칙 제80조① + 학과별 grad_course_policy)
  const gradAllowedSet = (gp.allowed_codes || []).length ? new Set((gp.allowed_codes || []).map(canon)) : null;
  let gradExclRe = null;
  if (gp.exclude_name_re) {
    try { gradExclRe = new RegExp(gp.exclude_name_re); } catch { gradExclRe = null; }
  }
  const gradOwnRows = [];
  const gradExtRows = [];
  const gradIssues = [...gradUnderage];
  let anyGradTaken = gradUnderage.length > 0;
  for (const r of validRows) {
    if (!isGradCourse(r) || isReqMatched(r)) continue;
    anyGradTaken = true;
    if (isThesis(r)) {
      gradIssues.push({ row: r, reason: "대학원 논문연구 과목 — 학부 전공선택 미인정" });
      continue;
    }
    if (gp.no_doctor && isDoctorOnly(r)) {
      gradIssues.push({ row: r, reason: "'박사' 과정 표기 과목 — 학부 수강·전공인정 불가" });
      continue;
    }
    if (gp.main_only && entry.type !== "main") {
      gradIssues.push({ row: r, reason: `${spec.major} 주전공 학생만 대학원 과목 전선 인정` });
      continue;
    }
    if (gp.af_only && r.grading && !/^A/i.test(r.grading)) {
      gradIssues.push({ row: r, reason: "A~F 평가 이론 과목만 전공선택 인정" });
      continue;
    }
    if (gradExclRe && gradExclRe.test(r.name || "")) {
      gradIssues.push({ row: r, reason: `제외 과목 (${gp.exclude_name_re})` });
      continue;
    }
    const isGradMajorCls = hasCls(r, "전선") || hasCls(r, "전필") || hasCls(r, "대학원");
    if (isGradOwnDept(r) && isGradMajorCls) {
      if (gradAllowedSet && !gradAllowedSet.has(canon(r.sbjt_cd))) {
        gradIssues.push({ row: r, reason: `지정 대학원 인정 과목(${gradAllowedSet.size}과목) 외` });
        continue;
      }
      gradOwnRows.push(r);
    } else if (!gp.exclude_external_grad && isRecog(r)) {
      gradExtRows.push(r);
    }
  }

  // 학기당 상한(per_term_max) 및 누적 상한(track_max / total_max) 적용
  let gradOwnCr = 0;
  const gradCapNotes = [];
  if (gradOwnRows.length) {
    if (gp.per_term_max != null) {
      const byTerm = new Map();
      for (const r of gradOwnRows) {
        const tk = r.year || r.term ? `${r.year}|${r.term}` : "__single__";
        byTerm.set(tk, (byTerm.get(tk) || 0) + r.credits);
      }
      for (const [tk, sum] of byTerm) {
        const capped = Math.min(sum, gp.per_term_max);
        gradOwnCr += capped;
        if (sum > gp.per_term_max) {
          const tLabel = tk === "__single__" ? "동일 학기" : semLabel(tk);
          gradCapNotes.push(`${tLabel} 학기당 ${gp.per_term_max}학점 상한 초과분 ${sum - gp.per_term_max}학점 제외`);
        }
      }
    } else {
      gradOwnCr = gradOwnRows.reduce((s, r) => s + r.credits, 0);
    }
    const rawTotalCap = gp.track_max && track.key in gp.track_max ? gp.track_max[track.key] : gp.total_max;
    if (rawTotalCap != null && gradOwnCr > rawTotalCap) {
      gradCapNotes.push(`대학원 과목 누적 상한(${rawTotalCap}학점) 초과분 ${gradOwnCr - rawTotalCap}학점 제외`);
      gradOwnCr = rawTotalCap;
    }
  }

  const majorSelRows = [...ugMajorSelRows, ...gradOwnRows];
  const recogRows = gp.counts_toward_recog_max ? [...ugRecogRows, ...gradExtRows, ...gradOwnRows] : [...ugRecogRows, ...gradExtRows];
  let recogCounted = recogRows;
  if (track.recog_max_courses != null)   // 과목 수 상한: 학점 높은 순 N과목만 인정(학생 유리)
    recogCounted = [...recogRows].sort((a, b) => b.credits - a.credits).slice(0, track.recog_max_courses);
  let recogCr = recogCounted.reduce((s, r) => s + r.credits, 0);
  if (track.recog_max != null) recogCr = Math.min(recogCr, track.recog_max);   // recog_max 학점 상한 (econ 12 / me 15 / stat 9; 부전공 0)
  const illegalCr = suriIllegal ? validRows.filter((r) => r.sbjt_cd === suri.combined.code).reduce((s, r) => s + r.credits, 0) : 0;
  const ugSelCr = ugMajorSelRows.reduce((s, r) => s + r.credits, 0);
  const selectCredits = gp.counts_toward_recog_max ? ugSelCr + recogCr : ugSelCr + gradOwnCr + recogCr;
  const majorCr = majorReqCr + selectCredits - illegalCr;
  const selectMinCredits = Math.max(0, track.major_min_credits - reqCreditsFixed);

  const gyRows = validRows.filter((r) => hasCls(r, "교양"));
  const gyBuckets = (ruleset && ruleset.buckets) || [];
  const byKey = {}; gyBuckets.forEach((b) => { byKey[b.key] = b; });
  const flexRecog = (areaCodes && areaCodes.flex_recognition) || {};
  const isLegacyEra = ruleset?.era === "2022" || gyBuckets.some((b) => b.key === "world");
  const areaLabels = (areaCodes && areaCodes.area_labels) || {};
  const legacyLabels = (areaCodes && areaCodes.legacy_labels) || areaLabels;
  const modernLabels = (areaCodes && areaCodes.modern_labels) || areaLabels;
  const fineInfo = (sb) => {
    const s = String(sb || "");
    const baseFine = ((areaCodes && areaCodes.exceptions) || {})[s]
      || ((areaCodes && areaCodes.codes) || {})[s.split(".")[0]] || "";
    if (isLegacyEra && areaCodes?.legacy_world?.[s]) {
      return { fine: areaCodes.legacy_world[s], baseFine, viaLegacy: true };
    }
    return { fine: baseFine, baseFine, viaLegacy: false };
  };
  const fineOf = (sb) => fineInfo(sb).fine;
  const CLAVES_GROUP = {
    w_lang: "culture", w_art: "culture", culture: "culture",
    w_hist: "history", history: "history",
    w_pol: "human", w_soc: "human", human: "human",
    w_tech: "scisense", w_life: "scisense", scisense: "scisense",
  };
  const areaKeyFor = (bk, f) => (bk === "claves" ? (CLAVES_GROUP[f] || f) : f);
  // 과목이 들어갈 수 있는 버킷 키 목록(버킷 순서 유지). 통계처럼 교차인정(flex_recognition) 규칙이 있으면 여러 버킷에 적격.
  const eligOf = (r) => {
    const ov = _gradAreaOv[r.sbjt_cd];
    if (ov) return ov in byKey ? [ov] : [];          // 수동 override → 해당 버킷 단일 배정
    const f = fineOf(r.sbjt_cd);
    if (!f) return [];
    const markers = flexRecog[f] || [];
    return gyBuckets.filter((b) => (b.areas || []).includes(f) || markers.some((m) => (b.areas || []).includes(m))).map((b) => b.key);
  };
  const bucketCr = {}, bucketAreas = {}, bucketFineCr = {};
  gyBuckets.forEach((b) => { bucketCr[b.key] = 0; bucketAreas[b.key] = new Set(); bucketFineCr[b.key] = {}; });
  const addTo = (bk, r) => {
    bucketCr[bk] += r.credits;
    const f = fineOf(r.sbjt_cd), bdef = byKey[bk];
    if (f && bdef && (bdef.areas || []).includes(f)) {   // 영역 카운트·하위영역 학점은 해당 버킷 소속 세부영역만 (override·flex 오염 방지)
      bucketAreas[bk].add(areaKeyFor(bk, f));
      bucketFineCr[bk][f] = (bucketFineCr[bk][f] || 0) + r.credits;
    }
  };
  // 1패스: 적격 버킷 1개인 과목 즉시 배정. 2패스: 다중적격(flex) 과목은 부족분 큰 버킷부터 그리디 배정 → 최소충족 최대화(오탈락 방지).
  const assign = new Map(), flexRows = [];
  let gyTotal = 0;
  for (const r of gyRows) {
    gyTotal += r.credits;
    const elig = eligOf(r);
    if (elig.length === 1) { assign.set(r, elig[0]); addTo(elig[0], r); }
    else if (elig.length > 1) flexRows.push([r, elig]);
  }
  for (const [r, elig] of flexRows) {
    let best = elig[0], bestDef = byKey[best].min - bucketCr[best];
    for (const k of elig) {
      const def = byKey[k].min - bucketCr[k];
      if (def > bestDef) { best = k; bestDef = def; }
    }
    assign.set(r, best); addTo(best, r);
  }
  // 학문의 세계 교차배분(pre-25): 하위영역 학점 하한 — 인문·사회계는 자연계 영역 ≥N, 자연·공계는 인문계 영역 ≥N
  const areaMinCr = (b, am) => (am.areas || []).reduce((s, a) => s + ((bucketFineCr[b.key] || {})[a] || 0), 0);

  // 전공선택필수: 전공선택 내 부분집합 게이트. 학점은 전공선택에 이미 산입되므로 reqCreditsFixed(전공필수 학점)에는 넣지 않는다.
  // slots[] 각각이 한 '과목'(유사교과 codes[] 중 1과목만 인정); min_slots개 이상의 slot을 채워야 함.
  const selReq = track.select_required;
  let selReqSlots = 0, selReqDone = 0;
  let selReqItems = [];
  if (selReq && Array.isArray(selReq.slots) && selReq.slots.length) {
    selReqSlots = selReq.min_slots != null ? selReq.min_slots : selReq.slots.length;
    selReqItems = selReq.slots.map((s) => {
      const done = (s.codes || []).some((cd) => takenCodes.has(cd));
      if (done) selReqDone++;
      return { label: s.name, code: (s.codes || [])[0], done };
    });
  }

  let majorAllMet = majorCr >= track.major_min_credits && reqDoneN >= reqTotalN && !suriIllegal;
  if (track.select_min > 0) majorAllMet = majorAllMet && majorSelRows.length >= track.select_min;
  if (selectMinCredits > 0) majorAllMet = majorAllMet && selectCredits >= selectMinCredits;
  if (selReqSlots > 0) majorAllMet = majorAllMet && selReqDone >= selReqSlots;

  // 교양 세부 요건 사전 판정 (글쓰기 필수과목, 단대·학번별 외국어 요건, 버킷별 영역·하위영역)
  const wItems = (ruleset?.writing_req?.items || []).map((it) => {
    const direct = (it.codes || []).some((cd) => takenCodes.has(cd));
    const viaSub = !direct && (it.substitute_codes || []).some((cd) => takenCodes.has(cd));
    return {
      label: viaSub && it.substitute_label ? `${it.label} (${it.substitute_label} 대체)` : it.label,
      done: direct || viaSub,
      viaSub,
      subCr: viaSub ? (Number(it.substitute_credits) || 0) : 0,
      code: (it.codes || [])[0] || "",
    };
  });
  const writingDoneN = wItems.filter((x) => x.done).length;
  const writingReqMet = !wItems.length || writingDoneN >= wItems.length;
  const writingSubCr = wItems.reduce((s, x) => s + x.subCr, 0);

  const engTiers = (areaCodes && areaCodes.english_tiers) || {};
  const engBasicSet = new Set(engTiers.basic || []);
  const eng1Set = new Set(engTiers.eng1 || []);
  const eng2Set = new Set(engTiers.eng2 || []);
  const engAdvSet = new Set(engTiers.adv || []);
  const engAllSet = new Set([...engBasicSet, ...eng1Set, ...eng2Set, ...engAdvSet]);
  const jungSet = new Set((areaCodes && (areaCodes.junggeup || areaCodes.junggeup_codes)) || []);

  const rawFreq = ruleset && ruleset.foreign_req;
  const batchFreq = rawFreq?.by_batch?.[String(entry.year)];
  const freq = rawFreq ? (batchFreq ? { ...rawFreq, ...batchFreq } : rawFreq) : null;
  const fRows = gyRows.filter((r) => fineOf(r.sbjt_cd) === "foreign");
  const basicTaken = fRows.filter((r) => engBasicSet.has(r.sbjt_cd));
  const eng1Taken = fRows.filter((r) => eng1Set.has(r.sbjt_cd));
  const eng2Taken = fRows.filter((r) => eng2Set.has(r.sbjt_cd));
  const advTaken = fRows.filter((r) => engAdvSet.has(r.sbjt_cd));
  const engRows = [...eng1Taken, ...eng2Taken, ...advTaken];
  const engCr = engRows.reduce((s, r) => s + r.credits, 0);
  const secRows = fRows.filter((r) => !engAllSet.has(r.sbjt_cd));
  const secCr = secRows.reduce((s, r) => s + r.credits, 0);
  const secJung = secRows.filter((r) => jungSet.has(r.sbjt_cd) || jungSet.has(canon(r.sbjt_cd)));
  const tepsExempt = !!(_gradState.tepsExempt || {})[blkIdx];

  const foreignMode = freq?.mode || (freq?.english_progression ? "hum_progression" : "");
  let foreignReqMet = true;
  let humEngDone = false, humEngLabel = "", humEngHintCode = "F21.101";
  let vetHasEng = false, vetHasTwo = false, vetAdvSpeaking = false;
  const tepsMinCourses = freq?.min_courses || 2;
  let tepsHasCourses = true, tepsEngMet = true;
  if (freq && gyBuckets.some((b) => b.key === "foreign")) {
    if (foreignMode === "hum_progression") {
      if (eng1Taken.length && (eng2Taken.length || advTaken.length)) {
        humEngDone = engCr >= 6;
        humEngLabel = `영어 단계 이수: 대학영어 1 + 상위 단계 (${engCr}학점)`;
      } else if (eng1Taken.length) {
        humEngLabel = `영어 단계 이수: 대학영어 1 이수 → 다음 단계(대학영어 2·고급영어) 1과목 추가 필요 (총 6학점)`;
        humEngHintCode = "F21.201";
      } else if (eng2Taken.length && advTaken.length) {
        humEngDone = engCr >= 6;
        humEngLabel = `영어 단계 이수: 대학영어 2 + 고급영어 (${engCr}학점)`;
      } else if (eng2Taken.length) {
        humEngLabel = `영어 단계 이수: 대학영어 2 이수 → 다음 단계(고급영어) 1과목 추가 필요 (총 6학점)`;
        humEngHintCode = "F21.301";
      } else if (advTaken.length) {
        humEngDone = true;
        humEngLabel = `영어 단계 이수: 고급영어 ${advTaken.length}과목(${engCr}학점) — 고급영어 배치 기준 충족`;
      } else {
        humEngLabel = `영어 이수 확인: 고급영어 배치 시 1과목(3학점), 대학영어 1·2 배치 시 다음 단계 포함 2과목(6학점)`;
        humEngHintCode = "F21.101";
      }
      const secMin = freq.second_lang_min || 0;
      const secJungMin = freq.second_lang_junggeup || 0;
      foreignReqMet = humEngDone && (!secMin || secCr >= secMin) && (!secJungMin || secJung.length >= secJungMin);
    } else if (foreignMode === "vet_eng_plus_any") {
      vetHasEng = engRows.length >= 1;
      vetHasTwo = fRows.length >= (freq.min_courses || 2);
      vetAdvSpeaking = (freq.adv_speaking_codes || []).some((cd) => takenCodes.has(cd));
      foreignReqMet = vetHasEng && vetHasTwo;
    } else if (foreignMode === "teps_eng1") {
      tepsHasCourses = fRows.length >= tepsMinCourses;
      tepsEngMet = engRows.length >= 1 || tepsExempt;
      foreignReqMet = tepsHasCourses && tepsEngMet;
    }
  }

  const bucketEval = {};
  gyBuckets.forEach((b) => {
    const isWriting = b.key === "writing" || b.key === "writingB";
    const isForeign = b.key === "foreign";
    const needMin = isWriting ? Math.max(0, b.min - writingSubCr) : b.min;
    const crOk = bucketCr[b.key] >= needMin;
    const areasOk = !b.pick_min_areas || bucketAreas[b.key].size >= b.pick_min_areas;
    const subAreasOk = (b.area_min || []).every((am) => am.ref || areaMinCr(b, am) >= am.min);
    const extraOk = (isWriting ? writingReqMet : true) && (isForeign ? foreignReqMet : true);
    const met = crOk && areasOk && subAreasOk && extraOk;
    let warnHint = "";
    if (crOk && !met) {
      if (isWriting && !writingReqMet) warnHint = `필수 과목 미충족 (${writingDoneN}/${wItems.length})`;
      else if (isForeign && !foreignReqMet) warnHint = "외국어 세부 요건 미충족";
      else if (!areasOk) warnHint = `영역 수 미충족 (${bucketAreas[b.key].size}/${b.pick_min_areas}영역)`;
      else if (!subAreasOk) warnHint = "하위 영역 학점 미충족";
    }
    bucketEval[b.key] = { needMin, crOk, met, warnHint };
  });

  const deptGenMet = (g) => validRows.some((r) => r.name === g.name) || gyRows.some((r) => r.name.includes(g.name));
  const engMin = track.english_min_courses ?? spec.english_min_courses ?? 1;
  const engFound = validRows.filter((r) => r.lang === "영어").length;
  const engUnknown = validRows.filter((r) => r.lang == null).length;
  const engManual = !!(_gradState.eng || {})[blkIdx];
  const engMet = !track.general || engFound >= engMin || engManual;
  const gyAllMet = !track.general || (
    gyTotal >= ((ruleset && ruleset.total_min) || 0)
    && gyBuckets.every((b) => bucketEval[b.key].met)
    && (spec.dept_required_general || []).every(deptGenMet)
  );
  const ok = majorAllMet && (!track.general || (totalCr >= spec.total_credits && gyAllMet && engMet));

  const sections = [];
  // 1) summary — 졸업/교양 only for tracks that earn the degree (심화전공·다전공 주전공)
  const cards = [];
  if (track.general) cards.push(_gradBar("졸업 학점", totalCr, spec.total_credits, "학점", ok, "세부 요건 미충족"));
  cards.push(_gradBar(`전공 학점 · ${track.name}`, majorCr, track.major_min_credits, "학점", majorAllMet, "전공 세부 요건 미충족"));
  if (track.general) cards.push(_gradBar("교양 학점", gyTotal, (ruleset && ruleset.total_min) || 0, "학점", gyAllMet, "교양 세부 요건 미충족"));
  sections.push(el("div", { className: "grad-cards" }, ...cards));

  // 2) 전공
  const chkItem = (label, done, code, pending = false) => el("div", { className: "chk" + (done ? " done" : " miss") },
    el("span", { className: "chk-i", role: "img", "aria-label": done ? "충족" : "미이수" },
      icon(done ? "circleCheck" : "circle", "is-sm")),
    !done && code
      ? el("a", { href: "#", className: "chk-find", title: "시간표에서 이 과목 찾기",
          onclick: (e) => { e.preventDefault(); findCourseInTimetable(code); } }, `${label} `)
      : el("span", {}, `${label} `),
    code ? el("span", { className: "chk-code" }, code)
      : pending ? el("span", { className: "chk-code" }, "코드 미정")
      : document.createTextNode(""));
  const major = el("section", { className: "grad-sec" }, el("h3", {}, "전공"));
  // 전필 과목 목록이 있으면 과목 바, 없고 학점만 알면 안내 노트(0/0 거짓 충족 방지)
  if (reqTotalN > 0)
    major.append(_gradBar(
      `전공필수 (${reqDoneN}/${reqTotalN}과목${reqCreditsFixed ? ` · ${reqCreditsFixed}학점` : ""})`,
      reqDoneN, reqTotalN, "과목"));
  else if ((track.required_credits || 0) > 0)
    major.append(el("div", { className: "grad-note" }, chkItems.some((it) => it.ref)
      ? `전공필수 ${track.required_credits}학점 (졸업 판정 기준) — 아래는 카탈로그 전필 과목(참고), 학과 택N·초과태깅 가능 → 직접 확인`
      : `전공필수 ${track.required_credits}학점 — 개별 과목 코드 미수집, 직접 확인 (전공선택 학점은 차감 반영)`));
  else if (track.required_credits === 0)
    major.append(el("div", { className: "grad-note" }, "전공필수 없음 — 전공선택으로 전공학점 충족"));
  else if (chkItems.some((it) => it.ref))
    major.append(el("div", { className: "grad-note" }, "전공필수 — 카탈로그 파생 과목(참고). 전필 학점이 전공 총학점을 초과(초과태깅 가능) → 실제 전필은 학과 확인"));
  const chk = el("div", { className: "grad-chklist" });
  // 무조건 이수(고정) 먼저, 그다음 택N 그룹별 안내문 + 후보 과목
  chkItems.filter((it) => !it.gkey).forEach((it) => chk.append(chkItem(it.label, it.done, it.code, it.pending)));
  [...new Set(chkItems.filter((it) => it.gkey).map((it) => it.gkey))].forEach((gk) => {
    const gi = chkItems.filter((it) => it.gkey === gk);
    chk.append(el("div", { className: "grad-note grp" }, `${gi[0].group} — 아래 ${gi[0].groupSize}과목 중 ${gi[0].groupN}과목 이상`));
    gi.forEach((it) => chk.append(chkItem(it.label, it.done, it.code, it.pending)));
  });
  major.append(chk);
  if (selReqSlots > 0) {
    major.append(_gradBar(`전공선택필수 (${Math.min(selReqDone, selReqSlots)}/${selReqSlots}과목)`,
      Math.min(selReqDone, selReqSlots), selReqSlots, "과목"));
    const sc = el("div", { className: "grad-chklist" });
    sc.append(el("div", { className: "grad-note grp" },
      `${selReq.label || "전공선택필수"} — 아래 ${selReq.slots.length}과목 중 ${selReqSlots}과목 이상`
      + (selReq.min_credits ? ` (${selReq.min_credits}학점 이상, 전공선택 학점에 포함)` : " (전공선택 학점에 포함)")));
    selReqItems.forEach((it) => sc.append(chkItem(it.label, it.done, it.code)));
    major.append(sc);
  }
  if (suriIllegal)
    major.append(el("div", { className: "grad-flag warn is-blocking" },
      icon("warning", "is-sm"),
      el("span", {}, `${track.name}은 수리통계(${suri.combined.code}) 이수 불가 — 수리통계 1·2로 이수해야 하며 전공학점에서 제외됨`)));
  if (track.select_min > 0) major.append(_gradBar("전공선택 (과목 수)", majorSelRows.length, track.select_min, "과목"));
  if (selectMinCredits > 0) major.append(_gradBar("전공선택 (학점)", selectCredits, selectMinCredits, "학점"));
  if (recogCr) major.append(el("div", { className: "grad-note" }, `전공선택인정: ${recogCr}학점 반영`));
  if (gradOwnCr) major.append(el("div", { className: "grad-note" }, `대학원 과목 전공선택: ${gradOwnCr}학점 반영`));
  gradCapNotes.forEach((msg) => major.append(el("div", { className: "grad-flag warn" },
    icon("warning", "is-sm"), el("span", {}, msg))));
  if (gradIssues.length) {
    gradIssues.forEach(({ row: r, reason }) => major.append(el("div", { className: "grad-flag warn" },
      icon("warning", "is-sm"), el("span", {}, `대학원 과목 미인정 · ${r.name} (${r.sbjt_cd}): ${reason}`))));
  }
  if (anyGradTaken && gp.note) major.append(el("div", { className: "grad-note" }, `· 대학원 과목 규정: ${gp.note}`));
  const courseLine = (r, includeDept = true) => el("div", { className: "gfold-row" },
    el("span", { className: "gfr-name" }, r.name),
    el("span", { className: "gfr-code" }, r.sbjt_cd),
    el("span", { className: "gfr-cr" }, `${r.credits}학점`),
    ...(includeDept ? [el("span", { className: "gfr-dept" }, r.dept || "—")] : []));
  const foldCount = ugMajorSelRows.length + gradOwnRows.length + (gp.counts_toward_recog_max ? ugRecogRows.length + gradExtRows.length : recogRows.length);
  if (foldCount) {
    const fold = el("details", { className: "grad-fold" });
    fold.append(el("summary", {}, `전공선택 인정 과목 ${foldCount}개 · ${selectCredits}학점`));
    if (ugMajorSelRows.length) {
      fold.append(el("div", { className: "gfold-grp" }, "전공 (전선)"));
      ugMajorSelRows.forEach((r) => fold.append(courseLine(r)));
    }
    if (gradOwnRows.length) {
      const gCapParts = [];
      if (gp.per_term_max != null) gCapParts.push(`학기당 최대 ${gp.per_term_max}학점`);
      const tc = gp.track_max && track.key in gp.track_max ? gp.track_max[track.key] : gp.total_max;
      if (tc != null) gCapParts.push(`최대 ${tc}학점`);
      const gCap = gCapParts.length ? ` (${gCapParts.join(", ")}, 반영 ${gradOwnCr}학점)` : ` (반영 ${gradOwnCr}학점)`;
      fold.append(el("div", { className: "gfold-grp" }, "대학원 과목 (전선 인정)" + gCap));
      gradOwnRows.forEach((r) => fold.append(courseLine(r)));
    }
    const extDisplayRows = gp.counts_toward_recog_max ? [...ugRecogRows, ...gradExtRows] : recogRows;
    if (extDisplayRows.length) {
      const capParts = [];
      if (track.recog_max_courses != null) capParts.push(`최대 ${track.recog_max_courses}과목`);
      if (track.recog_max != null) capParts.push(`최대 ${track.recog_max}학점`);
      const cap = capParts.length ? ` (${capParts.join(", ")}, 반영 ${recogCr})` : "";
      fold.append(el("div", { className: "gfold-grp" }, "타과 인정" + cap));
      extDisplayRows.forEach((r) => fold.append(courseLine(r)));
    }
    major.append(fold);
  }
  sections.push(major);

  // 3) 교양 (degree tracks only)
  if (track.general && ruleset) {
    const eraTag = isLegacyEra ? " · 2024 이전 입학 기준(학문의 기초/세계/선택교양)" : " · 2025+ 공통교육과정";
    const gen = el("section", { className: "grad-sec" }, el("h3", {}, `교양 · ${ruleset.college || "공통교육과정"}${eraTag}`));

    gyBuckets.forEach((b) => {
      const be = bucketEval[b.key];
      const nm = b.pick_min_areas ? `${b.name} · ${bucketAreas[b.key].size}/${b.pick_min_areas}영역` : b.name;
      gen.append(_gradBar(nm, bucketCr[b.key], be.needMin, "학점", be.met, be.warnHint));
      (b.area_min || []).forEach((am) => {
        const sub = el("div", { className: "grad-subarea" });
        if (am.ref) sub.append(el("div", { className: "grad-note" }, `${am.label || "참고 하위영역"}: ${areaMinCr(b, am)}/${am.min}학점 (참고·비강제)`));
        else sub.append(_gradBar(`${am.label || "필수 하위영역"}`, areaMinCr(b, am), am.min, "학점"));
        gen.append(sub);
      });
      // 글쓰기와 말하기 / 사고와 표현 세부 과목 체크리스트
      if ((b.key === "writing" || b.key === "writingB") && wItems.length) {
        const wbox = el("div", { className: "gy-chk-box" });
        wItems.forEach((it) => wbox.append(chkItem(it.label, it.done, it.code)));
        if (ruleset.writing_req.note) wbox.append(el("div", { className: "grad-note" }, "· " + ruleset.writing_req.note));
        gen.append(wbox);
      }
      // 단과대·학번별 외국어 세부 체크리스트
      if (b.key === "foreign" && freq) {
        const fbox = el("div", { className: "gy-chk-box" });
        if (foreignMode === "hum_progression") {
          fbox.append(chkItem(humEngLabel, humEngDone, humEngDone ? "" : humEngHintCode));
          if (freq.second_lang_min) {
            fbox.append(chkItem(`제2외국어 ${secCr}/${freq.second_lang_min}학점`, secCr >= freq.second_lang_min, ""));
            if (freq.second_lang_junggeup) {
              fbox.append(chkItem(
                `제2외국어 중급 이상 ${secJung.length}/${freq.second_lang_junggeup}과목`,
                secJung.length >= freq.second_lang_junggeup, ""));
            }
          }
        } else if (foreignMode === "vet_eng_plus_any") {
          fbox.append(chkItem(`외국어 총 ${fRows.length}/${freq.min_courses || 2}과목 이상`, vetHasTwo, ""));
          fbox.append(chkItem(
            vetHasEng ? `영어 1과목 이상 이수 (${engRows.length}과목)` : "영어 1과목 필수 (기초영어 제외)",
            vetHasEng, vetHasEng ? "" : "F21.101"));
          if (vetAdvSpeaking) {
            fbox.append(chkItem("고급영어: 발표 이수 확인 (TEPS 801/New 453 이상 필수 과목)", true, ""));
          }
        } else if (foreignMode === "teps_eng1") {
          const cutoff = freq.teps_cutoff || "900/525";
          const [oldT, newT] = cutoff.split("/");
          const cutoffTxt = newT ? `TEPS ${oldT}점(New ${newT}점)` : `TEPS ${oldT}점`;
          fbox.append(chkItem(`외국어 ${fRows.length}/${tepsMinCourses}과목 이상`, tepsHasCourses, ""));
          if (engRows.length >= 1) {
            fbox.append(chkItem(`영어 1과목 이상 이수 (${engRows.length}과목 · ${cutoffTxt} 이하 기준 충족)`, true, ""));
          } else {
            fbox.append(chkItem(`영어 1과목 필수 (${cutoffTxt} 이하 해당 시)`, tepsExempt, tepsExempt ? "" : "F21.101"));
            fbox.append(el("label", { className: "grad-flag eng" + (tepsExempt ? " ok" : "") },
              el("input", { type: "checkbox", checked: tepsExempt,
                onchange: (ev) => { (_gradState.tepsExempt || (_gradState.tepsExempt = {}))[blkIdx] = ev.target.checked; _gradSave(GRAD_STATE_KEY, _gradState); renderGrad(); } }),
              el("span", {}, ` 입학 시 ${cutoffTxt} 초과 (영어 1과목 필수 면제)`)));
          }
        }
        if (basicTaken.length) {
          fbox.append(el("div", { className: "grad-flag warn" },
            icon("warning", "is-sm"),
            el("span", {}, "기초영어는 필수 영어(대학영어 1·2/고급영어) 대체 불가 — 상위 단계 추가 이수 필요")));
        }
        if (freq.note) fbox.append(el("div", { className: "grad-note" }, "· " + freq.note));
        gen.append(fbox);
      }
    });
    gen.append(...gradNotesBlock(ruleset.notes));
    // 권장과목(*)·중급이상 같은 '코드 목록 중 N과목' 요건 — 자문(advisory), 졸업 판정(ok)에는 미반영(오탈락 방지)
    (ruleset.required_one_of || []).forEach((req) => {
      if (req.list === "junggeup" && freq?.second_lang_junggeup) return;  // 외국어 체크리스트에 통합 표시
      const poolSet = new Set((areaCodes && areaCodes[req.list]) || []);
      const matched = gyRows.filter((r) => poolSet.has(r.sbjt_cd) || poolSet.has(canon(r.sbjt_cd)));
      const need = req.min_courses || 1;
      const met = matched.length >= need;
      gen.append(el("div", { className: "grad-flag adv" + (met ? " ok" : "") },
        icon(met ? "circleCheck" : "circle", "is-sm"),
        el("span", {}, `${req.label} (${matched.length}/${need}과목) · 참고·비강제`)));
      if (req.note) gen.append(el("div", { className: "grad-note" }, "· " + req.note));
      if (matched.length) {
        const fold = el("details", { className: "grad-fold" });
        fold.append(el("summary", {}, `인정 과목 ${matched.length}개`));
        matched.forEach((r) => fold.append(courseLine(r, false)));
        gen.append(fold);
      }
    });
    gen.append(el("div", { className: "grad-subh" }, "교양 강좌 영역 (코드 자동분류 · 필요 시 수정)"));
    if (!gyRows.length) gen.append(el("div", { className: "grad-note" }, "선택한 시간표에 교양 강좌가 없습니다."));
    gyRows.forEach((r) => {
      const cur = assign.has(r) ? assign.get(r) : "";
      const { fine, baseFine, viaLegacy } = fineInfo(r.sbjt_cd);
      const legLabel = legacyLabels[fine] || areaLabels[fine] || "";
      const modLabel = modernLabels[baseFine || fine] || areaLabels[baseFine || fine] || "";
      const primaryLabel = isLegacyEra ? legLabel : modLabel;
      const isKnownElective = !cur && !!fine;
      const emptyOptLabel = isKnownElective ? `자유선택 (${primaryLabel})` : "미분류";
      const sel = el("select", { className: "gy-area" + (cur || isKnownElective ? "" : " unset"),
        onchange: (e) => { _gradAreaOv[r.sbjt_cd] = e.target.value; _gradSave(GRAD_AREA_KEY, _gradAreaOv); renderGrad(); } },
        el("option", { value: "" }, emptyOptLabel),
        ...gyBuckets.map((b) => el("option", { value: b.key }, b.name)));
      sel.value = cur;
      const pills = [];
      if (isLegacyEra) {
        if (legLabel) {
          pills.push(el("span", {
            className: "gy-fine" + (viaLegacy ? " legacy-hit" : " era-leg"),
            title: viaLegacy ? "2025 개편 코드를 구 편람 동일 과목명 기준으로 입학 당시 영역에 대조함(학과 최종 확인 권장)" : "입학 당시(2024 이전) 교양 구분",
          }, `입학기준: ${legLabel}`));
        }
        if (modLabel && modLabel !== legLabel) {
          pills.push(el("span", { className: "gy-fine era-mod", title: "2025+ 공통교육과정 현행 구분" }, `현행: ${modLabel}`));
        }
      } else {
        if (modLabel) {
          pills.push(el("span", { className: "gy-fine era-mod", title: "2025+ 공통교육과정 현행 구분" }, modLabel));
        }
        const isLegacyCode = /^(0\d\d|L0\d{3})\./.test(r.sbjt_cd || "");
        if (isLegacyCode && legLabel && legLabel !== modLabel) {
          pills.push(el("span", { className: "gy-fine era-leg", title: "2024 이전 구 코드 구분" }, `구: ${legLabel}`));
        }
      }
      gen.append(el("div", { className: "gy-row" },
        el("span", { className: "gy-name" }, `${r.name} (${r.credits})`, ...(pills.length ? [el("span", { className: "gy-pills" }, ...pills)] : [])), sel));
    });
    sections.push(gen);
  }

  // 4) 기타 요건
  const extra = el("section", { className: "grad-sec" }, el("h3", {}, "기타 요건"));
  if (track.general) {
    (spec.dept_required_general || []).forEach((g) => {
      const met = deptGenMet(g);
      extra.append(el("div", { className: "grad-flag" + (met ? " ok" : "") },
        icon(met ? "circleCheck" : "circle", "is-sm"),
        el("span", {}, `${g.name} 필수`)));
    });
    if (engFound >= engMin) {
      extra.append(el("div", { className: "grad-flag ok" },
        icon("circleCheck", "is-sm"),
        el("span", {}, `영어진행강좌 ${engMin}과목 이상 이수 (시간표의 영어강의 ${engFound}과목)`)));
    } else {
      const engOk = engManual;
      const seen = `시간표의 영어강의 ${engFound}과목` +
        (engUnknown ? ` · 강의언어 정보가 없는 강좌 ${engUnknown}개(2026 1학기 이전)는 직접 확인` : "");
      extra.append(el("label", { className: "grad-flag eng" + (engOk ? " ok" : "") },
        el("input", { type: "checkbox", checked: engOk,
          onchange: (e) => { (_gradState.eng || (_gradState.eng = {}))[blkIdx] = e.target.checked; _gradSave(GRAD_STATE_KEY, _gradState); renderGrad(); } }),
        el("span", {}, ` 영어진행강좌 ${engMin}과목 이상 이수 (${seen})`)));
    }
  }
  extra.append(...gradNotesBlock(spec.notes));
  sections.push(extra);

  const node = el("section", { className: "grad-block" },
    el("h2", { className: "grad-block-h" },
      el("span", { className: "gbh-mark " + (ok ? "ok" : "no"), role: "img", "aria-label": ok ? "충족" : "미충족" },
        icon(ok ? "circleCheck" : "circleX")),
      `${GRAD_TYPE_LABEL[entry.type] || ""} · ${spec.major} ${entry.year}학번 · ${track.name}`),
    ...sections);
  return { node, ok };
}

// ---------- 여석 알림 (in-tab seat alerts) ----------
// A watched class is checked against the live trend file while any tab of the
// site is open: every WATCH_POLL_MS (a revalidating fetch — 304 when nothing
// was published) and whenever the tab comes back into view. An alert fires on
// the transition to 여석 > 0, not while seats merely stay open.
const WATCH_KEY = "snu_seat_watch";
const WATCH_POLL_MS = 10 * 60 * 1000;
let _watch = _loadWatch();
let _watchTimer = 0;
function _loadWatch() {
  try {
    const v = JSON.parse(localStorage.getItem(WATCH_KEY));
    if (_isRecord(v) && _isRecord(v.items)) {
      const items = {};
      for (const [id, it] of Object.entries(v.items))
        if (_isRecord(it) && _isString(it.label) && _isString(it.year) && _isString(it.term)
            && _isString(it.key) && _isNullable(it.seats, _isInteger)) items[id] = it;
      const opts = _isRecord(v.opts) ? { skipConflicts: v.opts.skipConflicts === true } : {};
      return { items, opts };
    }
  } catch { /* unreadable: start empty */ }
  return { items: {}, opts: {} };
}
function _saveWatch() { _storeWrite(WATCH_KEY, _watch); }
function _onWatchChanged(repaintChart = true) {
  _saveWatch();
  renderWatchList();
  startWatchPolling();
  if (repaintChart && _trend.key) drawTrendChart();
}
const watchId = (year, term, key) => `${year}|${term}|${key}`;
function _addWatch(c) {
  _watch.items[watchId(c.year, c.term, c.key)] = { year: c.year, term: c.term, key: c.key,
    label: c.label, seats: c.seats ?? null, added: Math.floor(Date.now() / 1000) };
}
async function _askNotifyPermission() {
  if ("Notification" in window && Notification.permission === "default") {
    try { await Notification.requestPermission(); } catch { /* unsupported */ }
  }
}
// Watch every bookmarked class whose term has live 인원 data (other terms
// cannot be checked). Classes already watched are left as they are.
async function watchWishlist() {
  const idx = await dataIndex();
  const live = new Set(idx.terms.filter((t) => t.trend).map((t) => `${t.year}|${t.term}`));
  let added = 0, already = 0, unsupported = 0;
  for (const c of wishlist) {
    if (c.term === "MANUAL" || !live.has(`${c.year}|${c.term}`)) { unsupported++; continue; }
    const key = `${c.sbjt_cd}(${c.lt_no})`;
    if (_watch.items[watchId(c.year, c.term, key)]) { already++; continue; }
    _addWatch({ year: c.year, term: c.term, key,
      label: `${c.name}${c.professor ? " · " + c.professor : ""}`,
      seats: c.quota != null && c.applied != null ? c.quota - c.applied : null });
    added++;
  }
  if (added) await _askNotifyPermission();
  _onWatchChanged();
  showToast(`찜한 강좌 ${added}개 알림 등록`
    + (already ? ` · 이미 등록 ${already}개` : "")
    + (unsupported ? ` · 인원 데이터가 없는 학기 ${unsupported}개 제외` : ""));
  return { added, already, unsupported };
}
function watchButton(c, className) {
  const id = watchId(c.year, c.term, c.key);
  const b = el("button", { type: "button", className: className + " watch-btn icon-label" });
  const paint = () => {
    const on = !!_watch.items[id];
    b.replaceChildren(icon(on ? "bellOff" : "bell", "is-sm"),
      document.createTextNode(on ? "여석 알림 끄기" : "여석 알림"));
    b.setAttribute("aria-pressed", String(on));
    b.title = on ? "이 강좌의 여석 알림을 끕니다" : "여석이 생기면 알려 드립니다 (이 사이트가 열려 있는 동안)";
  };
  b.addEventListener("click", async () => {
    if (_watch.items[id]) delete _watch.items[id];
    else {
      _addWatch(c);
      await _askNotifyPermission();
      showToast(c.seats > 0
        ? `알림 등록 · 지금 여석 ${c.seats}개 — 여석이 0이 됐다가 다시 생기면 알려 드립니다.`
        : "알림 등록 · 여석이 생기면 알려 드립니다 (사이트가 열려 있는 동안).");
    }
    paint();
    _onWatchChanged(false);
  });
  paint();
  return b;
}
// One check at a time: the interval, a tab coming back into view, and a newly
// added watch can overlap, and two concurrent checks would both see the old
// seat count and alert twice.
let _watchCheck = null;
function checkWatches() {
  if (!_watchCheck) _watchCheck = _checkWatches().finally(() => { _watchCheck = null; });
  return _watchCheck;
}
async function _checkWatches() {
  const byTerm = new Map();
  for (const [id, it] of Object.entries(_watch.items)) {
    const k = `${it.year}|${it.term}`;
    if (!byTerm.has(k)) byTerm.set(k, []);
    byTerm.get(k).push([id, it]);
  }
  if (!byTerm.size) return;
  const idx = await dataIndex();
  for (const [k, entries] of byTerm) {
    const [year, term] = k.split("|");
    const meta = idx.terms.find((t) => t.year === year && t.term === term);
    if (!meta?.trend) continue;
    let data;
    try {
      data = await _fetchJson("data/trend/" + meta.trend, _validateTrendData,
        { label: "trend", source: `trend ${meta.trend}`, fetchOpts: { cache: "no-cache" } });
    } catch (e) { console.warn(`seat watch: ${e.message}`); continue; }
    const last = data.t.length - 1;
    for (const [id, it] of entries) {
      const enc = data.series[it.key];
      if (!enc) continue;
      const q = _cpAt(enc.q, last), a = _cpAt(enc.a, last);
      if (q == null || a == null) continue;
      const seats = q - a;
      if (seats > 0 && !(it.seats > 0)) {
        const why = await _watchSuppressed(it);
        it.suppressed = why;                      // shown in the list; null = alerted
        if (!why) notifySeat(id, it, seats);
      } else if (seats <= 0) it.suppressed = null;
      it.seats = seats;
      it.checked = data.t[last];
    }
  }
  _saveWatch();
  renderWatchList();
}
// With "시간표와 겹치면 알리지 않기" on, an opening is not announced for a class
// already on the current timetable or one that clashes with it. Returns the
// reason, or null to alert.
async function _watchSuppressed(it) {
  if (!_watch.opts?.skipConflicts) return null;
  const k = parseClassParam(`${it.year}|${it.term}/${it.key}`);
  if (!k) return null;
  const row = (await lookupLocal([[k.year, k.term, k.sbjt, k.lt]]))[0];
  if (!row) return null;
  if (timetable.some((c) => classKey(c) === classKey(row))) return "이미 시간표에 있음";
  return overlapsBusy(row, timetableBusy()) ? "시간표와 겹침" : null;
}
function notifySeat(id, it, seats) {
  const body = `${it.label} — 여석 ${seats}개`;
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      const n = new Notification("여석이 생겼습니다", { body, tag: id });
      n.onclick = () => { window.focus(); location.hash = trendHash(it.year, it.term, it.key); };
    } catch { /* e.g. mobile browsers that only allow service-worker notifications */ }
  }
  showToast("여석이 생겼습니다 · " + body);
}
function startWatchPolling() {
  const any = Object.keys(_watch.items).length > 0;
  if (!any && _watchTimer) { clearInterval(_watchTimer); _watchTimer = 0; }
  if (!any || _watchTimer) return;
  _watchTimer = setInterval(checkWatches, WATCH_POLL_MS);
  checkWatches();
}
function renderWatchList() {
  const box = $("#trendWatch"); if (!box) return;
  const items = Object.entries(_watch.items);
  const skip = $("#watchSkipConflicts");
  if (skip) skip.checked = !!_watch.opts?.skipConflicts;
  box.classList.toggle("hidden", !items.length);
  const list = $("#trendWatchList"); list.replaceChildren();
  for (const [id, it] of items) {
    const open = it.seats > 0;
    list.append(el("li", {},
      el("a", { className: "tf-name", href: trendHash(it.year, it.term, it.key) }, it.label),
      el("span", { className: "tf-seat" + (open ? " open" : "") },
        it.seats == null ? "여석 —" : `여석 ${it.seats}`),
      el("span", { className: "tf-at" },
        (it.suppressed && it.seats > 0 ? `${it.suppressed} · 알림 생략 · ` : "")
        + (it.checked ? `확인 ${fmtTsFull(it.checked, TREND_TZ)}` : "확인 전")),
      el("button", { type: "button", className: "wish-mini", title: "알림 해제",
        "aria-label": `${it.label} 알림 해제`,
        onclick: () => { delete _watch.items[id]; _onWatchChanged(); } }, "해제")));
  }
  const perm = "Notification" in window ? Notification.permission : "unsupported";
  $("#trendWatchMeta").textContent = perm === "granted"
    ? "사이트가 열려 있는 동안 10분마다 확인하고, 여석이 생기면 브라우저 알림을 보냅니다."
    : "사이트가 열려 있는 동안 10분마다 확인합니다. 브라우저 알림이 꺼져 있어 화면 안에만 표시됩니다.";
}
let _toastTimer = 0;
// in-page replacements for alert() / confirm(): no modal browser dialogs
function notify(text) { showToast(text); }
// in-page choice among labelled values: [[value, label], ...] -> Promise<value>
function askChoice(text, choices) {
  return new Promise((resolve) => {
    showToast(text, choices.map(([value, label]) => ({ label, onClick: () => resolve(value) })),
      { sticky: true });
  });
}
function askConfirm(text, okLabel = "확인") {
  return new Promise((resolve) => {
    showToast(text, [{ label: okLabel, onClick: () => resolve(true) },
                     { label: "취소", onClick: () => resolve(false) }], { sticky: true });
  });
}
function askConfirmModal(text, { title = "확인", detail = "", okLabel = "확인", cancelLabel = "취소", danger = false } = {}) {
  const dlg = $("#confirmModal");
  if (!dlg || typeof dlg.showModal !== "function") return askConfirm(text, okLabel);
  const prevFocus = document.activeElement;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      dlg.removeEventListener("cancel", onCancel);
      dlg.removeEventListener("click", onBackdrop);
      if (dlg.open) dlg.close();
      dlg.classList.add("hidden");
      prevFocus?.focus?.();
      resolve(ok);
    };
    const onCancel = (e) => { e.preventDefault(); finish(false); };
    const onBackdrop = (e) => {
      if (e.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) finish(false);
    };
    const okBtn = el("button", {
      type: "button", className: "confirm-ok" + (danger ? " danger" : ""),
      onclick: () => finish(true),
    }, okLabel);
    const cancelBtn = el("button", {
      type: "button", className: "ghost confirm-cancel",
      onclick: () => finish(false),
    }, cancelLabel);
    dlg.replaceChildren(
      el("div", { className: "cm-head" },
        el("h3", { id: "confirmTitle" }, title),
        el("button", { type: "button", className: "d-close", "aria-label": "닫기", onclick: () => finish(false) }, icon("close"))),
      el("div", { className: "cm-body", id: "confirmMsg" },
        el("strong", {}, text),
        ...(detail ? [el("div", { style: "margin-top:6px" }, detail)] : [])),
      el("div", { className: "cm-foot" }, cancelBtn, okBtn),
    );
    dlg.addEventListener("cancel", onCancel);
    dlg.addEventListener("click", onBackdrop);
    dlg.classList.remove("hidden");
    dlg.showModal();
    cancelBtn.focus();
  });
}
function showToast(text, actions, { sticky = false } = {}) {
  let t = $("#toast");
  if (!t) { t = el("div", { id: "toast", className: "toast", role: "status", "aria-live": "polite" }); document.body.append(t); }
  t.replaceChildren(text);
  for (const action of [].concat(actions || []))
    t.append(el("button", { type: "button", className: "toast-act",
      onclick: () => { t.classList.remove("show"); clearTimeout(_toastTimer); action.onClick(); } }, action.label));
  t.classList.add("show");
  clearTimeout(_toastTimer);
  if (!sticky) _toastTimer = setTimeout(() => t.classList.remove("show"), 6000);
}

// ---------- theme (system / light / dark) ----------
const THEME_KEY = "snu_theme";
const THEME_LABEL = { system: "테마: 시스템", light: "테마: 라이트", dark: "테마: 다크" };
function currentTheme() {
  try { const v = localStorage.getItem(THEME_KEY); return v === "light" || v === "dark" ? v : "system"; }
  catch { return "system"; }
}
function applyTheme(theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const b = $("#themeToggle");
  if (b) { b.replaceChildren(icon(theme));
    b.title = THEME_LABEL[theme]; b.setAttribute("aria-label", THEME_LABEL[theme] + " (바꾸기)"); }
  if (_trend.key && _trend.data) drawTrendChart();   // chart colors are drawn in
}
function cycleTheme() {
  const next = { system: "light", light: "dark", dark: "system" }[currentTheme()];
  try { if (next === "system") localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, next); }
  catch { /* private mode: applies to this page only */ }
  applyTheme(next);
}
let _trendResize = 0;                            // redraw at the new width (rotation)
window.addEventListener("resize", () => {
  clearTimeout(_trendResize);
  _trendResize = setTimeout(() => { if (_trend.key && _trend.data) drawTrendChart(); }, 150);
});
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
  if (currentTheme() === "system" && _trend.key && _trend.data) drawTrendChart();
});

// ---------- share links ----------
// #search/<query>          a search: filters as short URL parameters
// #class/<year|term>/<key> one class's detail drawer
// #trend/<year|term>/<key> one class's 인원 추이 chart
let _filtersReadyResolve;
const _filtersReady = new Promise((resolve) => { _filtersReadyResolve = resolve; });
const SHARE_FIELDS = [["year", "y", "year"], ["term", "t", "term"], ["name", "q", "name"],
  ["department", "d", "department"], ["room", "r", "roomFilter"], ["credits", "cr", "credits"]];
const SHARE_CHIPS = [["classifications", "c", "typeChips"], ["levels", "lv", "levelChips"],
  ["grades", "g", "gradeChips"], ["gradings", "gd", "gradingChips"], ["days", "day", "dayChips"]];
const SHARE_FLAGS = [["englishOnly", "en"], ["switchableOnly", "sw"], ["emptyOnly", "fit"],
  ["timedOnly", "tm"], ["seatsOnly", "seat"], ["cancelOnly", "cv"]];
const ADV_FLAG_KEYS = new Set();
const shareUrl = (hash) => location.origin + location.pathname + location.search + hash;
const classHash = (year, term, key) =>
  `#class/${encodeURIComponent(`${year}|${term}`)}/${encodeURIComponent(key)}`;
const trendHash = (year, term, key) =>
  `#trend/${encodeURIComponent(`${year}|${term}`)}/${encodeURIComponent(key)}`;
function searchHash(f) {
  const p = new URLSearchParams();
  for (const [k, short] of SHARE_FIELDS) if (f[k] != null && f[k] !== "") p.set(short, f[k]);
  for (const [k, short] of SHARE_CHIPS) if (f[k]?.length) p.set(short, f[k].join(","));
  for (const [k, short] of SHARE_FLAGS) if (f[k]) p.set(short, "1");
  if (f.timeSlots?.length) {
    p.set("ts", f.timeSlots.map((iv) => `${iv.day}:${iv.a}-${iv.b}`).join(","));
    if (f.timeMode === "fit") p.set("tmode", "fit");
  }
  return "#search/" + p.toString();
}
// "year|term/SBJT(LT)" -> { year, term, sbjt, lt, key } or null
function parseClassParam(param) {
  const m = /^(\d{4})\|([^/]+)\/(.+)\(([^()]+)\)$/.exec(param || "");
  return m ? { year: m[1], term: m[2], sbjt: m[3], lt: m[4], key: `${m[3]}(${m[4]})` } : null;
}
async function copyLink(url, btn) {
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch { /* insecure context */ }
  if (!ok) { window.prompt("아래 링크를 복사하세요", url); return; }
  if (!btn) return;
  const orig = [...btn.childNodes];
  btn.replaceChildren(icon("check", "is-sm"), document.createTextNode("복사됨"));
  setTimeout(() => { btn.replaceChildren(...orig); }, 1500);
}
async function applySearchLink(query) {
  await _filtersReady;
  const p = new URLSearchParams(query);
  for (const [, short, id] of SHARE_FIELDS) { const e = $("#" + id); if (e) e.value = p.get(short) ?? ""; }
  let advanced = !!(p.get("d") || p.get("r") || p.get("cr"));
  for (const [k, short, id] of SHARE_CHIPS) {
    const raw = (p.get(short) || "").split(",").filter(Boolean);
    const want = new Set(k === "levels"
      ? raw.map((v) => (GRAD_LEVELS.includes(v) ? "대학원" : v))
      : raw);
    if (want.size) advanced = true;
    $$(`#${id} .chip-tog`).forEach((ch) => ch.setAttribute("aria-pressed",
      String(ch.classList.toggle("on", want.has(ch.dataset.value)))));
  }
  const tsRaw = p.get("ts") || "";
  if (tsRaw) {
    const ivs = tsRaw.split(",").map((seg) => {
      const m = /^(\d):(\d+)-(\d+)$/.exec(seg.trim());
      return m ? { day: Number(m[1]), a: Number(m[2]), b: Number(m[3]) } : null;
    }).filter(Boolean);
    setTimeSelectionFromIntervals(ivs, p.get("tmode") === "fit" ? "fit" : "overlap");
    if (ivs.length) advanced = true;
  } else {
    setTimeSelectionFromIntervals([], "overlap");
  }
  for (const [k, short] of SHARE_FLAGS) {
    const e = $("#" + k); if (!e) continue;
    e.checked = p.get(short) === "1";
    if (e.checked && ADV_FLAG_KEYS.has(k)) advanced = true;
  }
  if (advanced && !$("#advFilters")?.classList.contains("open")) setAdvancedOpen(true);
  updateScope();
  await doSearch();
}
async function openClassLink(param) {
  const k = parseClassParam(param); if (!k) return;
  const found = (await lookupLocal([[k.year, k.term, k.sbjt, k.lt]]))[0];
  if (found) openDetail(found);
  else console.warn(`shared class ${param} not found`);
}
async function openTrendLink(param) {
  const k = parseClassParam(param); if (!k) return;
  await ensureTrend();
  const sel = $("#trendTerm"); if (!sel) return;
  const value = `${k.year}|${k.term}`;
  if (sel.value !== value && [...sel.options].some((o) => o.value === value)) {
    sel.value = value;
    await loadTrendTerm();
  }
  const c = (_trend.classes || []).find((x) => x.key === k.key);
  if (c) pickTrendClass(c);
  else showTrendMsg("이 학기의 인원 추이 데이터에 해당 강좌가 없습니다.");
}

// ---------- 강의실 (rooms) ----------
// Room names: twin of scraper/rooms.py (tested against the same fixture).
const ROOM_CAMPUS = { "#": "연건", "*": "평창" };
function normRoom(raw) {
  raw = String(raw ?? "").trim();
  if (!raw) return null;
  const campus = ROOM_CAMPUS[raw[0]] || "관악";
  const body = ROOM_CAMPUS[raw[0]] ? raw.slice(1) : raw;
  const parts = body.split("-").filter(Boolean)
    .map((p) => (/^[0-9]+$/.test(p) ? (p.replace(/^0+/, "") || "0") : p));
  if (!parts.length) return null;
  const building = parts.length >= 3 && /^[0-9]{1,2}$/.test(parts[1])
    ? `${parts[0]}-${parts[1]}` : parts[0];
  const name = parts.join("-");
  return { campus, building, name, key: `${campus}|${name}` };
}
const roomLabel = (r) => (r.campus === "관악" ? r.name : `${r.campus} ${r.name}`);
const roomParam = (r) => (r.campus === "관악" ? r.name : `${r.campus}:${r.name}`);
function parseRoomParam(param) {
  const i = param.indexOf(":");
  return i === -1 ? `관악|${param}` : `${param.slice(0, i)}|${param.slice(i + 1)}`;
}
// 2 < 9-2 < 10 < 10-1 < 100 < non-numeric (scraper/rooms.py building_rank)
function buildingRank(b) {
  const nums = b.split("-");
  return nums.every((n) => /^[0-9]+$/.test(n)) ? [0, ...nums.map(Number)] : [1, b];
}
function cmpRank(x, y) {
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}
function _validateRoomsIndex(raw, source = "rooms index") {
  _assertJson(_isRecord(raw) && Array.isArray(raw.rooms), source, "rooms must be an array");
  return raw.rooms
    .filter((r) => Array.isArray(r) && r.length === 6 && r.slice(0, 5).every(_isString)
      && _isInteger(r[5]))
    .map(([campus, building, name, year, term, terms]) =>
      ({ campus, building, name, key: `${campus}|${name}`, year, term, terms }));
}
function roomsIndex() {
  return _cachedJson("roomsIndex", "data/classes/rooms-index.json", _validateRoomsIndex, {
    label: "rooms index", fetchOpts: { cache: "no-cache" }, fallback: () => [],
    formatError: (e) => `rooms index unavailable — past-term rooms hidden (${e.message})`,
  });
}
// key -> {room, meets}: every timed meeting of one term's rows, per room. A
// meeting held in two rooms at once counts in both and names the other.
function roomMeetings(rows) {
  const out = new Map();
  for (const c of rows) for (const { s, day, a, b } of timedMeetings(c)) {
    if (!s.room) continue;
    const rs = s.room.split("/").map(normRoom).filter(Boolean);
    for (const r of rs) {
      if (!out.has(r.key)) out.set(r.key, { room: r, meets: [] });
      out.get(r.key).meets.push({ c, day, a, b,
        others: rs.filter((o) => o.key !== r.key).map(roomLabel) });
    }
  }
  return out;
}
// Rooms with no meeting overlapping [q.a, q.b) on q.day. `pool` adds rooms
// seen only in other terms (q.past), which carry `last` and no meetings.
function freeRooms(meetings, pool, q) {
  const inScope = (r) => r.campus === q.campus && (!q.building
    || r.building === q.building || r.building.startsWith(q.building + "-"));
  const out = [];
  for (const { room, meets } of meetings.values()) {
    if (!inScope(room)) continue;
    const today = meets.filter((m) => m.day === q.day);
    if (today.some((m) => m.a < q.b && m.b > q.a)) continue;
    const after = today.filter((m) => m.a >= q.b).sort((x, y) => x.a - y.a)[0];
    out.push({ room, current: true, next: after ? { a: after.a, c: after.c } : null, last: null });
  }
  if (q.past) for (const r of pool) {
    if (!inScope(r) || meetings.has(r.key)) continue;
    out.push({ room: r, current: false, next: null, last: { year: r.year, term: r.term } });
  }
  return out.sort((x, y) => cmpRank(buildingRank(x.room.building), buildingRank(y.room.building))
    || (x.room.name < y.room.name ? -1 : x.room.name > y.room.name ? 1 : 0));
}

const roomsState = { term: "", campus: "관악", building: "", day: 0, a: 9 * 60, b: 10 * 60, past: true };
let _roomsWired = false;
// Terms that have at least one class file; the default follows the site's semester.
// the same newest-first order as the 시간표 semester picker
function _termsNewestFirst(terms) {
  return terms.slice().sort((a, b) => semRankKey(`${b.year}|${b.term}`) - semRankKey(`${a.year}|${a.term}`));
}
async function roomTermOptions() {
  const idx = await dataIndex();
  return _termsNewestFirst(idx.terms).map((t) => ({ value: `${t.year}|${t.term}`, label: t.label, status: t.status }));
}
function _roomTimeOptions(sel, value) {
  sel.replaceChildren();
  for (let m = 8 * 60; m <= 23 * 60; m += 30)
    sel.append(el("option", { value: String(m), selected: m === value }, hhmm(m)));
}
let _roomsWiring = null;
async function wireRooms() {
  if (_roomsWired) return;
  if (_roomsWiring) return _roomsWiring;
  _roomsWiring = (async () => {
    const terms = await roomTermOptions();
    const termSel = $("#roomTerm");
    for (const t of terms) termSel.append(el("option", { value: t.value }, t.label));
    const want = meta.cur || defaultSemester();
    roomsState.term = terms.some((t) => t.value === want) ? want : (terms[0]?.value || "");
    termSel.value = roomsState.term;
    const daySel = $("#roomDay");
    DAYS.slice(0, 6).forEach((d, i) => daySel.append(el("option", { value: String(i) }, d)));
    const now = new Date();
    roomsState.day = Math.min((now.getDay() + 6) % 7, 5);
    daySel.value = String(roomsState.day);
    _roomTimeOptions($("#roomFrom"), roomsState.a);
    _roomTimeOptions($("#roomTo"), roomsState.b);
    const rerun = () => renderRoomsFinder();
    termSel.onchange = () => { roomsState.term = termSel.value; rerun(); };
    $("#roomCampus").onchange = (e) => {   // another campus has other buildings
      roomsState.campus = e.target.value; roomsState.building = ""; $("#roomBuilding").value = ""; rerun(); };
    $("#roomBuilding").oninput = (e) => { roomsState.building = e.target.value.trim(); rerun(); };
    daySel.onchange = () => { roomsState.day = Number(daySel.value); rerun(); };
    $("#roomFrom").onchange = (e) => {
      roomsState.a = Number(e.target.value);
      if (roomsState.b <= roomsState.a) { roomsState.b = roomsState.a + 60; $("#roomTo").value = String(roomsState.b); }
      rerun(); };
    $("#roomTo").onchange = (e) => {
      roomsState.b = Number(e.target.value);
      if (roomsState.b <= roomsState.a) { roomsState.a = roomsState.b - 60; $("#roomFrom").value = String(roomsState.a); }
      rerun(); };
    $("#roomPast").onchange = (e) => { roomsState.past = e.target.checked; rerun(); };
    $("#roomNow").onclick = async () => {
      // 지금 = today's semester too (the index marks it "current")
      const cur = terms.find((t) => t.status === "current");
      if (cur && cur.value !== roomsState.term) { roomsState.term = cur.value; termSel.value = cur.value; }
      const d = new Date(), day = (d.getDay() + 6) % 7;
      const m = Math.floor((d.getHours() * 60 + d.getMinutes()) / 30) * 30;
      const off = day > 5 || m < 8 * 60 || m >= 22 * 60;
      roomsState.day = Math.min(day, 5);
      roomsState.a = Math.max(8 * 60, Math.min(m, 22 * 60)); roomsState.b = roomsState.a + 60;
      daySel.value = String(roomsState.day);
      $("#roomFrom").value = String(roomsState.a); $("#roomTo").value = String(roomsState.b);
      await rerun();
      if (off) $("#roomsSummary")?.prepend(el("div", { className: "rooms-note" },
        "지금은 수업 시간이 아닙니다 — 가장 가까운 시간으로 맞췄어요."));
    };
    _roomsWired = true;
  })().finally(() => { _roomsWiring = null; });
  return _roomsWiring;
}
const _roomMeetCache = new Map();   // "year|term" -> roomMeetings(rows)
async function roomMeetingsFor(termKey) {
  if (!_roomMeetCache.has(termKey)) {
    const [y, t] = termKey.split("|");
    _roomMeetCache.set(termKey, roomMeetings(await termRows(y, t)));
  }
  return _roomMeetCache.get(termKey);
}
let _roomsRender = 0;
async function renderRoomsFinder() {
  const token = ++_roomsRender;
  const q = roomsState;
  const [meetings, pool] = await Promise.all([roomMeetingsFor(q.term), roomsIndex()]);
  if (token !== _roomsRender) return;
  const sum = $("#roomsSummary"), box = $("#roomsResults");
  box.replaceChildren();
  if (!meetings.size) {
    sum.replaceChildren("이 학기는 아직 강의실이 공개되지 않았습니다. 시간표가 공개되면 자동으로 채워집니다.");
    const idx = await dataIndex();
    const cands = idx.terms.filter((t) => `${t.year}|${t.term}` !== q.term)
      .sort((a, b) => semRankKey(`${b.year}|${b.term}`) - semRankKey(`${a.year}|${a.term}`));
    for (const t of cands.slice(0, 4)) {           // the newest few: one usually has rooms
      const key = `${t.year}|${t.term}`;
      if ((await roomMeetingsFor(key)).size) {
        if (token !== _roomsRender) return;
        sum.append(" ", el("button", { type: "button", className: "wish-mini", onclick: () => {
          roomsState.term = key; $("#roomTerm").value = key; renderRoomsFinder(); } }, `${t.label} 보기`));
        break;
      }
    }
    return;
  }
  const free = freeRooms(meetings, pool, q);
  const groups = new Map();
  for (const f of free) {
    if (!groups.has(f.room.building)) groups.set(f.room.building, []);
    groups.get(f.room.building).push(f);
  }
  const past = free.filter((f) => !f.current).length;
  sum.replaceChildren(
    el("div", { className: "rooms-count" },
      `${DAYS[q.day]} ${hhmm(q.a)}~${hhmm(q.b)} · ${q.campus} · 빈 강의실 ${free.length}개 · ${groups.size}개 건물`),
    el("div", { className: "rooms-note" }, "수업 기준입니다. 행사·시험·대관 예약은 알 수 없어요."
      + (past ? ` 과거 학기에만 있던 방 ${past}개는 추정입니다.` : "")));
  // A preliminary catalog can have some rooms assigned while other meetings are missing.
  const [year, term] = q.term.split("|");
  if (termStatus({ year, term }) === "upcoming") {
    const note = el("div", { className: "rooms-preview" }, "예비 편람 기준으로, 강의실 배정이 달라질 수 있습니다.");
    const current = _dataIndex.terms.find((t) => t.status === "current");
    if (current) note.append(el("button", { type: "button", className: "wish-mini",
      onclick: () => {
        roomsState.term = $("#roomTerm").value = `${current.year}|${current.term}`;
        renderRoomsFinder();
      } }, `${current.label} 보기`));
    sum.prepend(note);
  }
  if (!free.length) { box.append(el("div", { className: "rooms-empty" }, "조건에 맞는 빈 강의실이 없습니다.")); return; }
  let i = 0;
  for (const [bld, list] of groups) {
    const det = el("details", { className: "room-bld", open: !!q.building || i < 3 },
      el("summary", {}, `${bld}동 `, el("span", { className: "cnt" }, `빈 방 ${list.length}`)));
    const ul = el("div", { className: "room-list" });
    for (const f of list) {
      const a = el("a", { href: "#room/" + encodeURIComponent(roomParam(f.room)), "data-key": f.room.key },
        f.room.name);
      const info = !f.current
        ? [el("span", { className: "rtag est" }, "추정"),
           ` 마지막 수업 ${f.last.year} ${shortTermLabel(f.last.term, { fallback: false })}`]
        : [f.next ? `${hhmm(f.next.a)} 「${f.next.c.name}」 시작` : "이후 수업 없음"];
      ul.append(el("div", { className: "room-row" }, a, el("span", { className: "room-next" }, ...info)));
    }
    det.append(ul); box.append(det); i++;
  }
}
async function renderRooms(route, param) {
  await wireRooms();
  const week = route === "room" && param;
  $("#roomsFinder").classList.toggle("hidden", !!week);
  $("#roomWeek").classList.toggle("hidden", !week);
  if (week) await renderRoomWeek(param);
  else await renderRoomsFinder();
}

// One link per room of a '/'-joined room string (class detail, search rows).
function roomLinks(raw) {
  const frag = document.createDocumentFragment();
  String(raw || "").split("/").filter(Boolean).forEach((part, i) => {
    if (i) frag.append("/");
    const r = normRoom(part);
    if (!r) { frag.append(part); return; }
    frag.append(el("a", { className: "room-link", href: "#room/" + encodeURIComponent(roomParam(r)),
      title: `${roomLabel(r)} 주간 사용표`, onclick: (e) => e.stopPropagation() }, part));
  });
  return frag;
}
async function renderRoomWeek(param) {
  const key = parseRoomParam(param);
  const [meetings, pool] = await Promise.all([roomMeetingsFor(roomsState.term), roomsIndex()]);
  const hit = meetings.get(key), known = pool.find((r) => r.key === key);
  const room = hit?.room || known || null;
  const head = $("#roomHead"), grid = $("#roomGrid"), note = $("#roomNote");
  head.replaceChildren(); grid.replaceChildren(); note.textContent = "";
  if (!room) { head.append(el("h2", {}, param)); note.textContent = "강의실을 찾을 수 없습니다."; return; }
  const [y, t] = roomsState.term.split("|");
  const termLabel = `${y} ${shortTermLabel(t, { fallback: false })}`;
  const classes = new Set((hit?.meets || []).map((m) => classKey(m.c)));
  head.append(el("h2", {}, roomLabel(room)),
    el("span", { className: "rooms-note" },
      `${room.campus} · ${room.building}동 · ${termLabel} 수업 ${classes.size}개`
      + (known ? ` · 수업이 있던 학기 ${known.terms}개` : "")));
  // the schedule's own term select (spec): mirrors #roomTerm
  const sel = el("select", { "aria-label": "학기" });
  for (const o of $("#roomTerm").options)
    sel.append(el("option", { value: o.value, selected: o.value === roomsState.term }, o.textContent));
  sel.onchange = () => { roomsState.term = sel.value; $("#roomTerm").value = sel.value; renderRoomWeek(param); };
  head.append(sel);
  if (!hit) {
    note.append(`이번 학기(${termLabel}) 이 방에 배정된 수업이 없습니다. `);
    if (known) note.append(el("span", { className: "rtag est" }, "추정"),
      ` 마지막 수업 ${known.year} ${shortTermLabel(known.term, { fallback: false })}`);
    return;
  }
  const ms = hit.meets;
  const q = roomsState;   // the finder's window always fits in the grid
  const dayN = Math.max(5, q.day + 1, ...ms.map((m) => m.day + 1));
  const startMin = Math.min(9 * 60, Math.floor(Math.min(...ms.map((m) => m.a)) / 60) * 60, Math.floor(q.a / 60) * 60);
  const endMin = Math.max(18 * 60, Math.ceil(Math.max(...ms.map((m) => m.b)) / 60) * 60, Math.ceil(q.b / 60) * 60);
  const { head: gh, ttx } = paintWeekGrid(ms, { dayN, startMin, endMin, conflicts: false,
    decorate: (node, m) => { if (m.others?.length) node.append(el("span", { className: "co" }, `+${m.others.join(", ")} 동시 사용`)); },
    column: (d, col, yOf) => {
      if (d !== q.day) return;
      const w = el("div", { className: "ttx-window", title: "찾기에서 고른 시간" });
      w.style.top = yOf(Math.max(q.a, startMin)) + "px";
      w.style.height = Math.max(0, yOf(Math.min(q.b, endMin)) - yOf(Math.max(q.a, startMin))) + "px";
      col.append(w);
    } });
  grid.append(gh, ttx);
  note.textContent = `점선 = 찾기에서 고른 시간 (${DAYS[q.day]} ${hhmm(q.a)}~${hhmm(q.b)}). 수업 블록을 누르면 강의 상세가 열립니다.`;
}

// ---------- wire up ----------
// ---------- pages (top-nav router) ----------
// Hash routing: a bare "#trend" is route "trend"/no-param; "#code/M3502.019800"
// is route "code"/param "M3502.019800". Param-routes render a sub-view inside a
// host page (code -> explore). Spec 2 adds { prof: "explore" }.
const PAGE_FOR_ROUTE = { code: "explore", prof: "explore",
  search: "timetable", class: "timetable", room: "rooms" };
function parseHash() {
  const raw = (location.hash || "").slice(1);
  const i = raw.indexOf("/");
  if (i === -1) return { route: raw, param: "" };
  const tail = raw.slice(i + 1);
  let param = tail;
  try { param = decodeURIComponent(tail); } catch { /* malformed percent-encoding */ }
  return { route: raw.slice(0, i), param };
}
// Keep the active tab inside the (phone) scrolling strip. Sets scrollLeft directly so
// the page never scrolls vertically. Re-run when fonts load or tab widths change.
function _revealActiveTab() {
  const link = $("#topnav .nav-link.active"), strip = $("#topnav");
  if (!link || !strip) return;
  const l = link.offsetLeft - strip.offsetLeft, r = l + link.offsetWidth;
  if (l < strip.scrollLeft) strip.scrollLeft = l;
  else if (r > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = r - strip.clientWidth;
}
function showPage(name) {
  const pages = [...$$(".page")];
  if (!pages.length) return;
  if (!pages.some((p) => p.dataset.page === name)) name = pages[0].dataset.page;
  pages.forEach((p) => p.classList.toggle("active", p.dataset.page === name));
  $$("#topnav .nav-link").forEach((n) => {
    if (n.classList.toggle("active", n.dataset.page === name)) n.setAttribute("aria-current", "page");
    else n.removeAttribute("aria-current");
  });
  _revealActiveTab();
  // header semester toggle + scope count describe the 시간표 page only
  if ($("#topbarMeta")) $("#topbarMeta").hidden = name !== "timetable";
  if ($("#scopeInfo")) $("#scopeInfo").hidden = name !== "timetable";
  if (name === "trend") ensureTrend();   // lazy-init the trend page on first view
  if (name === "grad") renderGrad();     // recompute the audit each view
  window.scrollTo(0, 0);
}
let _routedHash = null;
function route() {
  if (location.hash === "#timetable")
    history.replaceState(history.state, "", location.pathname + location.search);
  _routedHash = location.hash;
  const { route: r, param } = parseHash();
  const page = PAGE_FOR_ROUTE[r] || r || (($$(".page")[0] || {}).dataset?.page);
  // any other route (back button, a pasted link) must not stay covered by an
  // open detail drawer
  if (r !== "class" && detailClass) closeDetail(false);
  showPage(page);
  if (page === "explore") renderExplore(r, param);
  if (page === "rooms") renderRooms(r, param);
  if (r === "search" && param) applySearchLink(param);
  if (r === "class" && param) openClassLink(param);
  if (r === "trend" && param) openTrendLink(param);
}
function setupNav() {
  const nav = $("#topnav"); if (!nav) return;
  nav.replaceChildren();
  $$(".page").forEach((p) => {
    if (p.dataset.nav === "false") return;   // legal pages: footer-only, not in top nav
    const isHome = p.dataset.page === "timetable";
    const link = el("a", { className: "nav-link", href: isHome ? "./" : "#" + p.dataset.page },
      p.dataset.title || p.dataset.page);
    link.dataset.page = p.dataset.page;
    link.onclick = (e) => {
      e.preventDefault();
      if (isHome) {
        if (location.hash) history.pushState(null, "", location.pathname + location.search);
        route();
        window.scrollTo(0, 0);
      } else if (location.hash === "#" + p.dataset.page) {
        window.scrollTo(0, 0);
      } else {
        location.hash = p.dataset.page;
      }
    };
    nav.append(link);
  });
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(_revealActiveTab);
    ro.observe(nav); nav.querySelectorAll(".nav-link").forEach((n) => ro.observe(n));
  }
  document.fonts?.ready.then(_revealActiveTab);
  window.addEventListener("hashchange", route);
  // back from an open detail drawer (its pushState entry) closes the drawer
  window.addEventListener("popstate", () => {
    if (detailClass && !history.state?.cpDetail) { closeDetail(false); return; }
    if (location.hash !== _routedHash) route();
  });
  route();
}

function init() {
  applyTheme(currentTheme());
  $("#undoBtn").append(icon("undo"));
  $("#redoBtn").append(icon("undo"));
  $("#themeToggle")?.addEventListener("click", cycleTheme);
  setupNav();        // build the nav from every .page partial that mounted
  buildFilters();   // construct the filter fields/dropdowns before anything fills them
  fillSelects();
  Promise.allSettled([loadTerms(), loadDepartments(), loadClassifications(),
    loadGrades(), loadGradings()]).then(() => _filtersReadyResolve());
  loadTimeStats();
  loadStatus().then((s) => {
    // if a refresh is already running (e.g. page reload), resume polling
    // ($("#refreshProgress") is absent on a production page without the admin panel)
    if (s && s.refresh && s.refresh.running && $("#refreshProgress")) {
      $("#refreshProgress").classList.remove("hidden");
      $("#refreshBtn").disabled = true;
      _pollAdminTask(_refreshTaskCfg);
    }
  });
  _seedActiveChanges();                       // instant banner from stored flags
  renderSheetsNow();                          // first paint synchronous (rAF may be parked if loaded hidden)
  renderTTNow();
  reconcileAll();                             // async: refresh all sheets vs latest catalog
  $("#searchForm").addEventListener("submit", doSearch);
  $("#searchForm").addEventListener("change", updateFilterPending);
  $("#searchForm").addEventListener("input", updateFilterPending);
  $("#timedOnly")?.addEventListener("change", () => {
    if (lastFilters) doSearch();
    else updateFilterPending();
  });
  $("#filterToggle").addEventListener("click", () =>
    setAdvancedOpen(!$("#advFilters").classList.contains("open")));
  $("#year").addEventListener("change", updateScope);
  $("#term").addEventListener("change", updateScope);
  $("#clearTT").addEventListener("click", clearTT);
  $("#undoBtn").addEventListener("click", undo);
  $("#redoBtn").addEventListener("click", redo);
  $("#wishToggle").addEventListener("click", () => toggleWishPanel(true));
  $("#resultsTab")?.addEventListener("click", () => toggleWishPanel(false));
  $("#wishExport").addEventListener("click", exportWishlist);
  $("#wishImport").addEventListener("click", () => $("#wishImportFile").click());
  $("#wishImportFile").addEventListener("change", (e) => {
    if (e.target.files[0]) importWishlist(e.target.files[0]);
    e.target.value = "";                     // allow re-importing the same file
  });
  renderWishlist();                          // seed the count
  renderWatchList();
  startWatchPolling();                       // 여석 알림: resume watching saved classes
  $("#watchSkipConflicts")?.addEventListener("change", (e) => {
    _watch.opts = { ..._watch.opts, skipConflicts: e.target.checked };
    _saveWatch();
  });
  $("#watchClearAll")?.addEventListener("click", async () => {
    if (!await askConfirm("여석 알림을 모두 해제할까요?", "모두 해제")) return;
    _watch.items = {};
    _onWatchChanged();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Object.keys(_watch.items).length) checkWatches();
  });
  $("#detailOverlay").addEventListener("click", closeDetail);
  $("#timeModal")?.addEventListener("cancel", closeTimeModal);
  $("#timeModal")?.addEventListener("click", (e) => {
    if (e.target !== e.currentTarget) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeTimeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (_timeModalOpen) return; // native dialog cancel
    closeDetail();
  });
  document.addEventListener("keydown", (e) => {
    if (_timeModalOpen || !(e.ctrlKey || e.metaKey)) return;
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || e.target.isContentEditable) return;
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); redo(); }
  });
  const refreshBtn = $("#refreshBtn");   // admin panel — absent in production
  if (refreshBtn) refreshBtn.addEventListener("click", refreshDB);
  const cntBtn = $("#cntBtn");           // 인원 추이 collection (admin only)
  if (cntBtn) {
    cntBtn.addEventListener("click", () => runCounts(false));
    $("#cntForceBtn").addEventListener("click", () => runCounts(true));
  }
  const prBtn = $("#profReviewLoad");    // dev panel — absent in production
  if (prBtn) prBtn.addEventListener("click", loadProfReview);
  const clBtn = $("#codeLinkReviewLoad");   // dev panel — absent in production
  if (clBtn) clBtn.addEventListener("click", loadCodeLinkReview);
  $("#loadMore").addEventListener("click", loadMore);
  $("#shareSearch")?.addEventListener("click", (e) => {
    if (lastFilters) copyLink(shareUrl(searchHash(lastFilters)), e.currentTarget);
  });
  $("#retrySearch")?.addEventListener("click", doSearch);
  window.matchMedia?.("(max-width: 760px)").addEventListener?.("change", () => renderTT());
  $("#showTimetable")?.addEventListener("click", jumpToTimetable);
  $("#backToSearch")?.addEventListener("click", backToSearch);
  const _updateJumpCoalesced = _rafCoalesce(updateJumpButtons);
  window.addEventListener("scroll", _updateJumpCoalesced, { passive: true });
  window.addEventListener("resize", _updateJumpCoalesced);
  $("#expXlsx").addEventListener("click", () => exportSearch("xlsx"));
  $("#expCsv").addEventListener("click", () => exportSearch("csv"));
  $("#ttPng").addEventListener("click", exportTTPng);
  $("#ttExport").addEventListener("click", exportTTJson);
  $("#ttImport").addEventListener("click", () => $("#ttImportFile").click());
  $("#ttImportFile").addEventListener("change", (e) => {
    if (e.target.files[0]) importTTJson(e.target.files[0]);
    e.target.value = "";   // allow re-importing the same file
  });
  $("#ttIcs").addEventListener("click", exportTTIcs);
  $("#ttGcal").addEventListener("click", exportToGoogleCalendar);
  $("#ttAddManual").addEventListener("click", (e) => {
    const closed = $("#manualForm").classList.toggle("hidden");
    e.currentTarget.setAttribute("aria-expanded", String(!closed));
  });
  $("#manualForm").addEventListener("submit", addManual);
  for (const id of ["icsStart", "icsEnd"]) {
    $("#" + id)?.addEventListener("input", updateCalendarNotice);
    $("#" + id)?.addEventListener("change", rememberSemesterDates);
  }
  applySemesterDates();
}
// calendar range = the semester's 개강~종강 from config.js; unknown -> empty and
// the exports refuse until the user fills it (no guessed "today + 16 weeks")
// Dates the user typed are kept per semester (this browser only) and win over config.js.
const SEM_DATES_KEY = "snu_sem_dates";
function _typedSemDates() {
  try { const v = JSON.parse(localStorage.getItem(SEM_DATES_KEY) || "{}"); return v && typeof v === "object" ? v : {}; }
  catch { return {}; }
}
function applySemesterDates() {
  const [start, end] = _typedSemDates()[meta.cur] || (window.SEMESTER_DATES || {})[meta.cur] || [];
  if ($("#icsStart")) $("#icsStart").value = start || "";
  if ($("#icsEnd")) $("#icsEnd").value = end || "";
  updateCalendarNotice();
}
function updateCalendarNotice() {
  const note = $("#calendarNotice"); if (!note) return;
  const filled = $("#icsStart")?.value && $("#icsEnd")?.value;
  note.textContent = filled || !meta.cur ? ""
    : `${semLabel(meta.cur)} 개강·종강일을 입력하면 캘린더로 내보낼 수 있습니다.`;
}
function rememberSemesterDates() {
  updateCalendarNotice();
  if (!meta.cur) return;
  const start = $("#icsStart")?.value || "", end = $("#icsEnd")?.value || "";
  const all = _typedSemDates();
  const official = (window.SEMESTER_DATES || {})[meta.cur] || [];
  if ((!start && !end) || (start === official[0] && end === official[1])) delete all[meta.cur];
  else all[meta.cur] = [start, end];
  try { localStorage.setItem(SEM_DATES_KEY, JSON.stringify(all)); } catch { /* private mode */ }
  _emitAccountChange();
}
// classes a calendar export leaves out (no meeting time yet)
function calendarSkipNote() {
  const tba = timetable.filter((c) => !c.removed && !timedMeetings(c).length);
  if (!tba.length) return "";
  return `시간미정 강좌 ${tba.length}개는 넣지 않았습니다: ${tba.slice(0, 3).map((c) => c.name).join(", ")}${tba.length > 3 ? ` 외 ${tba.length - 3}개` : ""}`;
}
// force all coalesced renders + the deferred meta write to run NOW. Used by PNG export
// (reads live DOM geometry) and on page hide (so a pending meta write isn't lost).
function flushUI() {
  renderSheets.flush();
  renderTT.flush();
  refreshCardStates.flush();
  flushMeta();
}
// ==================== 강의탐색 (Explore) ====================
// Cross-semester class/code search + per-sbjt_cd code page, built from the prebuilt
// data/explore-index.json (interned string tables + integer-coded offering rows).
let _EX = null;             // decoded index (load-once cache)
let _exLoading = null;      // in-flight fetch promise (dedupes concurrent callers)

// Row position 2 is an int OR an array of ints (Spec 2 co-professors). Always read
// as an array so the schema never reshapes.
function exProfs(row) {
  const p = row[2];
  return Array.isArray(p) ? p : [p];
}

// Known SNU term codes -> Korean short label (reuses the app's SEMESTER_LABEL map).
function exSemLabel(termIdx) {
  const t = _EX && _EX.terms[termIdx];
  if (!t) return "";
  return `${t[0]} ${shortTermLabel(t[1])}`;
}
function _exHashLink(className, hash, ...kids) {
  const a = el("a", { className, href: hash }, ...kids);
  a.onclick = (e) => { e.preventDefault(); location.hash = hash; };
  return a;
}
function _openExploreDetail() {
  $("#exploreSearch")?.classList.add("hidden");
  const box = $("#exploreDetail");
  if (box) box.classList.remove("hidden");
  return box;
}
function _exDetailEmpty(box, msg) {
  box.replaceChildren(el("div", { className: "ex-empty" },
    el("p", {}, msg),
    el("a", { className: "ex-back icon-label", href: "#explore" }, icon("arrowLeft", "is-sm"), "강의탐색으로")));
}
function _exDetailHead(title, sub) {
  return el("div", { className: "ex-detail-head" },
    el("a", { className: "ex-back icon-label", href: "#explore" }, icon("arrowLeft", "is-sm"), "강의탐색"),
    el("h2", { className: "ex-title" }, title),
    el("div", { className: "ex-sub" }, sub));
}

// Reverse index: profId -> [{ code, o }] over every offering row. Built once (O(N)
// over all rows) and cached. A co-taught row (position 2 = array) is listed under
// EACH member's profId, so no professor's class is ever hidden.
let _exProfIndex = null;
function exProfIndex() {
  if (_exProfIndex) return _exProfIndex;
  const m = new Map();
  for (const code of _EX.codes) {
    for (const o of code.o) {
      for (const pid of exProfs(o)) {
        let arr = m.get(pid);
        if (!arr) m.set(pid, arr = []);
        arr.push({ code, o });
      }
    }
  }
  _exProfIndex = m;
  return m;
}

async function ensureExploreData() {
  if (_EX) return _EX;
  if (_exLoading) return _exLoading;
  _exLoading = (async () => {
    try {
      const raw = await _fetchJson("data/explore-index.json", _validateExploreData,
        { label: "explore-index" });
      const byCode = new Map();
      for (const c of raw.codes) {
        // searchable string built once: all distinct names for this code + the code itself
        c.q = (c.names.map((i) => raw.strings.names[i]).join(" ") + " " + c.c).toLowerCase();
        byCode.set(c.c, c);
      }
      const profById = new Map();
      raw.strings.profs.forEach((p, i) => profById.set(p.id, i));
      _EX = {
        names: raw.strings.names, profs: raw.strings.profs, depts: raw.strings.depts,
        terms: raw.terms, codes: raw.codes, byCode, profById,
      };
      return _EX;
    } catch (e) {
      console.error(`explore index rejected: ${e.message}`);
      return _emptyExploreData();   // not cached: next visit retries
    } finally {
      _exLoading = null;
    }
  })();
  return _exLoading;
}

const EX_MAX_RESULTS = 50;
let _exSearchBound = false;

// Rank codes for a query: fuzzy over the prebuilt per-code searchable string, with a
// strong boost when the query is a case-insensitive prefix/exact of the sbjt_cd.
function exSearch(q) {
  if (!_EX) return [];
  const query = (q || "").trim();
  const ql = query.toLowerCase();
  const scored = [];
  for (const c of _EX.codes) {
    let s = nameScore(c.q, query);
    if (ql && c.c.toLowerCase().startsWith(ql)) s += 6;   // exact/prefix code match wins
    if (s > 0) scored.push([s, c]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, EX_MAX_RESULTS).map((x) => x[1]);
}

function exSearchProfs(q) {
  if (!_EX) return [];
  const query = (q || "").trim();
  if (!query) return [];
  const scored = [];
  _EX.profs.forEach((p, i) => {
    const s = nameScore(p.name, query);
    if (s > 0) scored.push([s, i]);
  });
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, EX_MAX_RESULTS).map((x) => x[1]);   // profIds
}

function exProfResultRow(profId) {
  const p = _EX.profs[profId];
  const depts = (p.depts || []).map((d) => _EX.depts[d]).filter(Boolean).join(", ") || "정보 없음";
  const n = (exProfIndex().get(profId) || []).length;
  return _exHashLink("ex-row ex-row-prof", "#prof/" + encodeURIComponent(p.id),
    el("span", { className: "ex-name" }, p.name || "정보 없음"),
    el("span", { className: "ex-tag ex-tag-prof" }, "교수"),
    el("span", { className: "ex-dept" }, depts),
    el("span", { className: "ex-meta" }, `강의 ${n}개`));
}

function exResultRow(c) {
  const name = _EX.names[c.names[0]] || "(이름 없음)";
  const top = c.o[0];                                   // newest offering
  const dept = _EX.depts[top[3]] || "정보 없음";
  const sem = exSemLabel(top[0]);
  return _exHashLink("ex-row", "#code/" + encodeURIComponent(c.c),
    el("span", { className: "ex-name" }, name),
    el("span", { className: "ex-code" }, c.c),
    el("span", { className: "ex-dept" }, dept),
    el("span", { className: "ex-meta" }, sem));
}

function renderExploreResults() {
  const q = $("#exploreQ")?.value || "";
  const box = $("#exploreResults"); if (!box) return;
  const profHits = exSearchProfs(q).map(exProfResultRow);
  const codeHits = exSearch(q).map(exResultRow);
  box.replaceChildren(...profHits, ...codeHits);
  const count = $("#exploreCount");
  if (count) count.textContent = q.trim()
    ? `교수 ${profHits.length} · 과목 ${codeHits.length}` : "";
}

function renderExploreSearch() {
  $("#exploreSearch")?.classList.remove("hidden");
  $("#exploreDetail")?.classList.add("hidden");
  if (!_exSearchBound) {
    const input = $("#exploreQ");
    if (input) {
      let t = 0;
      input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(renderExploreResults, 120); });
      _exSearchBound = true;
    }
  }
  renderExploreResults();
}

async function renderExplore(route, param) {
  await ensureExploreData();
  if (route === "code" && param) return renderCodeDetail(param);
  if (route === "prof" && param) return renderProfDetail(param);
  return renderExploreSearch();
}

function exProfLinks(row) {
  const wrap = el("span", { className: "ex-prof-links" });
  const named = exProfs(row).map((i) => _EX.profs[i]).filter((p) => p && p.name);
  if (!named.length) { wrap.append(document.createTextNode("정보 없음")); return wrap; }
  named.forEach((p, k) => {
    if (k) wrap.append(document.createTextNode(", "));
    wrap.append(_exHashLink("ex-plink", "#prof/" + encodeURIComponent(p.id), p.name));
  });
  return wrap;
}

// chronological sort key for an offering's term: year*10 + season rank.
// Descending = newest-first (year desc, then 겨울>2학기>여름>1학기 within a year).
function exTermChrono(termIdx) { const t = _EX.terms[termIdx]; return Number(t[0]) * 10 + termRank(t[1]); }

function renderCodeDetail(sbjt_cd) {
  const box = _openExploreDetail(); if (!box) return;
  const c = _EX.byCode.get(sbjt_cd);
  if (!c) { _exDetailEmpty(box, "해당 과목코드를 찾을 수 없습니다."); return; }

  const curName = _EX.names[c.names[0]] || "(이름 없음)";
  const depts = [...new Set(c.o.map((o) => _EX.depts[o[3]]).filter(Boolean))].join(", ") || "정보 없음";
  const header = _exDetailHead(curName, `${sbjt_cd} · ${depts}`);

  // rename notice: older distinct names (newest-first, skipping current)
  const older = c.names.slice(1).map((i) => _EX.names[i]).filter(Boolean);
  const rename = older.length
    ? el("div", { className: "ex-rename" }, "이전 명칭: " + older.join(", "))
    : el("div", { className: "ex-rename hidden" });

  // prev/next code links (Spec 3) filled into the reserved slot; empty -> hidden by CSS.
  const links = el("div", { id: "exCodeLinks", className: "ex-code-links" });
  renderCodeLinks(links, c);

  const table = el("div", { className: "ex-hist" });
  const rows = c.o.slice().sort((a, b) => exTermChrono(b[0]) - exTermChrono(a[0]));  // newest-first
  let prevTerm = null;
  const inTT = new Set(timetable.map(classKey));
  for (const o of rows) {
    const cls = "ex-hrow ex-hrow-open" + (prevTerm !== null && o[0] !== prevTerm ? " ex-sem-start"
      : prevTerm !== null ? " ex-sem-cont" : "");
    prevTerm = o[0];
    const [y, t] = _EX.terms[o[0]] || [];
    const ref = { year: y, term: t, sbjt_cd, lt_no: o[5] || "", name: curName };
    const row = el("div", { className: cls },
      el("span", { className: "ex-h-sem" }, exSemLabel(o[0])),
      el("span", { className: "ex-h-prof" }, exProfLinks(o)),
      el("span", { className: "ex-h-dept" }, _EX.depts[o[3]] || "정보 없음"),
      el("span", { className: "ex-h-sec" }, o[5] || "-"),
      el("span", { className: "ex-h-cr" }, (o[4] || 0) + "학점"));
    row.dataset.term = `${y}|${t}`; row.dataset.lt = o[5] || "";
    // the row opens that section's detail (it has 담기); links inside keep their own target
    row.addEventListener("click", (e) => { if (!e.target.closest("a, button")) openDetail(ref); });
    activatable(row, `${exSemLabel(o[0])} ${o[5] || ""}분반 상세 보기`);
    if (`${y}|${t}` === meta.cur) {      // the timetable's semester: add straight from here
      const added = inTT.has(classKey(ref));
      row.append(el("button", { type: "button", className: "radd ex-add" + (added ? " added" : ""),
        disabled: added, title: added ? "이미 추가됨" : "시간표에 추가",
        "aria-label": added ? "이미 추가됨" : "시간표에 추가",
        onclick: async () => {
          const [full] = await lookupLocal([[y, t, sbjt_cd, ref.lt_no]]);
          if (full) { addToTT(full); renderCodeDetail(sbjt_cd); }
        } }, added ? icon("check", "is-sm") : "담기"));
    }
    table.append(row);
  }

  box.replaceChildren(header, rename, links, table);
  window.scrollTo(0, 0);
  _fillExploreTimes(table, sbjt_cd);
}
// current / upcoming terms: each section row also shows its meeting times (the
// explore index has none; the term's class file does)
async function _fillExploreTimes(table, sbjt_cd) {
  const idx = await dataIndex();
  const open = new Set((idx?.terms || [])
    .filter((t) => t.status === "current" || t.status === "upcoming").map((t) => `${t.year}|${t.term}`));
  for (const row of table.querySelectorAll(".ex-hrow[data-term]")) {
    const key = row.dataset.term;
    if (!open.has(key)) continue;
    const [y, t] = key.split("|");
    let rows;
    try { rows = await termRows(y, t); } catch { return; }
    if (!table.isConnected) return;
    const c = rows.find((x) => x.sbjt_cd === sbjt_cd && x.lt_no === row.dataset.lt);
    if (!c) continue;
    row.append(el("span", { className: "ex-h-time" }, slotSummary(c.slots).join(" · ") || "시간미정"));
  }
}

function renderProfDetail(profIdStr) {
  const box = _openExploreDetail(); if (!box) return;
  const pid = _EX.profById.get(profIdStr);
  const p = pid == null ? null : _EX.profs[pid];
  if (!p) { _exDetailEmpty(box, "해당 교수를 찾을 수 없습니다."); return; }

  const depts = (p.depts || []).map((d) => _EX.depts[d]).filter(Boolean).join(", ") || "정보 없음";
  const refs = (exProfIndex().get(pid) || []).slice();   // {code, o}
  refs.sort((a, b) => exTermChrono(b.o[0]) - exTermChrono(a.o[0]));   // newest-first (year desc, season desc)
  const header = _exDetailHead(p.name || "정보 없음", `교수 · ${depts} · 강의 ${refs.length}개`);

  const list = el("div", { className: "ex-hist" });
  let prevTerm = null;
  for (const { code, o } of refs) {
    const others = exProfs(o).filter((i) => i !== pid).map((i) => _EX.profs[i]?.name).filter(Boolean);
    const nameLink = _exHashLink("ex-h-name", "#code/" + encodeURIComponent(code.c),
      _EX.names[o[1]] || "(이름 없음)");
    const semStart = prevTerm !== null && o[0] !== prevTerm; prevTerm = o[0];
    const row = el("div", { className: "ex-hrow ex-hrow-prof" + (semStart ? " ex-sem-start" : "") },
      el("span", { className: "ex-h-sem" }, exSemLabel(o[0])),
      nameLink,
      el("span", { className: "ex-h-code" }, code.c),
      el("span", { className: "ex-h-dept" }, _EX.depts[o[3]] || "정보 없음"));
    if (others.length) row.append(el("span", { className: "ex-h-co" }, "공동담당: " + others.join(", ")));
    list.append(row);
  }

  box.replaceChildren(header, list);
  window.scrollTo(0, 0);
}

async function loadProfReview() {
  const box = $("#profReview"); if (!box) return;
  await ensureExploreData();
  const byName = new Map();
  _EX.profs.forEach((p, i) => {
    if (!p.name) return;
    let a = byName.get(p.name); if (!a) byName.set(p.name, a = []);
    a.push(i);
  });
  const groups = [...byName.entries()].filter(([, ids]) => ids.length >= 2);
  box.replaceChildren(el("div", { className: "pr-count" },
    `${groups.length}개 그룹 · 같은 사람인 항목만 선택해 병합 (대표 = 강의 최다)`));
  for (const [name, ids] of groups.slice(0, 200)) {   // cap render
    const g = el("div", { className: "pr-group" }, el("div", { className: "pr-name" }, name));
    // One checkbox per identity record; the user ticks only the records that are
    // genuinely the same person. Canonical = the ticked record with the most
    // lectures (most-established identity), shown live before commit so nothing
    // is merged on a hidden assumption.
    const rows = ids.map((i) => {
      const p = _EX.profs[i];
      const depts = (p.depts || []).map((d) => _EX.depts[d]).filter(Boolean).join(", ");
      const n = (exProfIndex().get(i) || []).length;
      const cb = el("input", { type: "checkbox" });
      const node = el("label", { className: "pr-id" }, cb, ` ${depts || "?"} · 강의 ${n}개 · ${p.id.slice(0, 8)}`);
      return { cb, id: p.id, n, depts: depts || "?", node };
    });
    const preview = el("div", { className: "pr-preview" }, "선택 없음");
    const chosenSet = () => rows.filter((r) => r.cb.checked);
    const canonOf = (chosen) => chosen.reduce((a, b) => (b.n > a.n ? b : a));
    const update = () => {
      const chosen = chosenSet();
      if (chosen.length < 2) {
        preview.textContent = chosen.length ? "1개 선택 — 병합하려면 2개 이상" : "선택 없음";
        return;
      }
      const canon = canonOf(chosen);
      preview.textContent = `대표: ${canon.depts} (강의 ${canon.n}개) ← ` +
        chosen.filter((r) => r !== canon).map((r) => r.depts).join(", ");
    };
    rows.forEach((r) => { r.cb.onchange = update; g.append(r.node); });
    g.append(preview);
    const btn = el("button", { className: "pr-merge" }, "선택 병합 Merge selected");
    btn.onclick = async () => {
      const chosen = chosenSet();
      if (chosen.length < 2) { preview.textContent = "2개 이상 선택하세요"; return; }
      btn.disabled = true;
      const canon = canonOf(chosen);
      const members = chosen.filter((r) => r !== canon).map((r) => r.id);
      try {
        await api("/api/prof-merge", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ canonical: canon.id, members, note: `${name} selective merge ${new Date().toISOString().slice(0, 10)}` }) });
        btn.textContent = "저장됨 (다음 export 반영) Saved";
      } catch { btn.textContent = "실패 Failed"; btn.disabled = false; }
    };
    g.append(btn);
    box.append(g);
  }
}

// ---- 과목코드 변경 링크 (Spec 3): fill the reserved #exCodeLinks slot ----
// Renders 이전/이후 과목코드 as links to #code/<c>. conf 'confirmed' (curated
// fact) -> plain link; any inference ('high'/'low') -> link + 추정 badge. Display-only.
function exCodeLinkAnchor(entry) {
  const target = _EX.byCode.get(entry.c);
  const nm = target ? (_EX.names[target.names[0]] || "(이름 없음)") : "(알 수 없음)";
  const a = _exHashLink("ex-clink", "#code/" + encodeURIComponent(entry.c),
    el("span", { className: "ex-clink-name" }, nm),
    el("span", { className: "ex-clink-code" }, entry.c));
  if (entry.conf !== "confirmed") a.append(el("span", { className: "ex-badge-guess" }, "추정"));
  return a;
}

function renderCodeLinks(container, codeObj) {
  container.replaceChildren();
  const prev = codeObj.prev || [];
  const next = codeObj.next || [];
  if (!prev.length && !next.length) return;       // stays empty -> hidden by .ex-code-links:empty
  if (prev.length) {
    container.append(el("div", { className: "ex-clink-group" },
      el("span", { className: "ex-clink-label" }, "이전 과목코드"),
      ...prev.map(exCodeLinkAnchor)));
  }
  if (next.length) {
    container.append(el("div", { className: "ex-clink-group" },
      el("span", { className: "ex-clink-label" }, "이후 과목코드"),
      ...next.map(exCodeLinkAnchor)));
  }
}

// ---- Dev-only: inferred code-link review (guarded; nodes absent in production) ----
// Lists EVERY non-confirmed (추정) directed pair — both 'high' and 'low' — so any
// inference can be promoted to 확정(confirmed, a curated fact) or 거부(suppressed).
async function loadCodeLinkReview() {
  const box = $("#codeLinkReview"); if (!box) return;
  await ensureExploreData();
  const inferred = [];
  for (const c of _EX.codes) {
    for (const e of (c.next || [])) if (e.conf !== "confirmed") inferred.push({ prev: c.c, next: e.c, conf: e.conf });
  }
  box.replaceChildren(el("div", { className: "cl-count" }, `${inferred.length}개 추정 링크`));
  for (const { prev, next, conf } of inferred.slice(0, 200)) {
    const pc = _EX.byCode.get(prev), nc = _EX.byCode.get(next);
    const pn = pc ? (_EX.names[pc.names[0]] || "?") : "?";
    const nn = nc ? (_EX.names[nc.names[0]] || "?") : "?";
    const g = el("div", { className: "cl-group" },
      el("div", { className: "cl-pair" },
        el("span", { className: "cl-conf cl-conf-" + conf }, conf),
        ` ${pn} (${prev}) → ${nn} (${next})`));
    const ok = el("button", { className: "cl-confirm" }, "확정 Confirm");
    const no = el("button", { className: "cl-reject" }, "거부 Reject");
    const wireAction = (btn, endpoint, body) => {
      btn.onclick = async () => {
        ok.disabled = no.disabled = true;
        try {
          await api(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body) });
          btn.textContent = "저장됨 Saved";
        } catch { btn.textContent = "실패 Failed"; ok.disabled = no.disabled = false; }
      };
    };
    const today = () => new Date().toISOString().slice(0, 10);
    wireAction(ok, "/api/code-link", { prev, next, note: `confirmed ${today()}` });
    wireAction(no, "/api/code-suppress", { a: prev, b: next, note: `rejected ${today()}` });
    g.append(ok, no);
    box.append(g);
  }
}

addEventListener("pagehide", flushMeta);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushMeta(); });

const _accountListeners = [];
let _applyingRemote = false;
function _emitAccountChange(ev) {
  if (_applyingRemote) return;
  for (const fn of _accountListeners) { try { fn(ev); } catch { /* ignore */ } }
}

function _sanitizeBoolMap(obj) {
  const out = {};
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) if (v) out[String(k)] = true;
  }
  return out;
}
function _sanitizeGradList(arr) {
  if (!Array.isArray(arr)) return null;
  const clean = [];
  for (const e of arr) {
    if (!e || typeof e !== "object") continue;
    clean.push({
      type: typeof e.type === "string" ? e.type : "main",
      major: typeof e.major === "string" ? e.major : "",
      year: typeof e.year === "string" ? e.year : "",
    });
  }
  return clean.length ? clean : null;
}
function _sanitizeStringMap(obj) {
  const out = {};
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string" && v.length <= 80) out[String(k)] = v;
    }
  }
  return out;
}
function _sanitizeSemDates(obj) {
  const out = {};
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v) && v.length === 2
        && typeof v[0] === "string" && typeof v[1] === "string"
        && (!v[0] || iso.test(v[0])) && (!v[1] || iso.test(v[1]))) {
        out[String(k)] = [v[0], v[1]];
      }
    }
  }
  return out;
}

window._accountBridge = {
  getSnapshot() {
    const aid = activeId();
    const sheets = meta.ids.map((id) => ({
      localId: id,
      semester: meta.sems[id] || meta.cur || defaultSemester(),
      name: meta.names[id] || "시간표",
      classes: id === aid ? timetable.slice() : (liveSheets.get(id) || _readSheet(id)),
    }));
    return {
      sheets,
      wishlist: wishlist.slice(),
      gradState: {
        picks: { ...(_gradState.picks || {}) },
        list: Array.isArray(_gradState.list) ? _gradState.list.map((e) => ({ ...e })) : null,
        eng: { ...(_gradState.eng || {}) },
        tepsExempt: { ...(_gradState.tepsExempt || {}) },
      },
      gradGyArea: { ...(_gradAreaOv || {}) },
      semDates: _typedSemDates(),
    };
  },
  applySnapshot(merged) {
    _applyingRemote = true;
    try {
      // Remove previous sheet keys & per-sheet transient history from storage & memory.
      for (const oldId of meta.ids) {
        liveSheets.delete(oldId);
        delete _undo[oldId];
        delete _redo[oldId];
        delete _sheetChanges[oldId];
        try { localStorage.removeItem(_sheetKey(oldId)); } catch { /* ignore */ }
      }
      const curSem = meta.cur || defaultSemester();
      const prevSeen = (meta.seen && typeof meta.seen === "object") ? { ...meta.seen } : {};
      const nextIds = [];
      const nextNames = {};
      const nextCounts = {};
      const nextSems = {};
      const assignedIds = [];
      let nextId = Math.max(meta.nextId || 1, 1);

      for (const s of (merged.sheets || [])) {
        const id = nextId++;
        const cls = _validateStoredEntries(s.classes, "synced sheet");
        nextIds.push(id);
        nextNames[id] = String(s.name || "시간표");
        nextCounts[id] = cls.length;
        nextSems[id] = String(s.semester || curSem);
        _writeSheet(id, cls);
        assignedIds.push(id);
      }

      const activeForCur = nextIds.findIndex((id) => nextSems[id] === curSem);
      meta = {
        active: activeForCur >= 0 ? activeForCur : (nextIds.length ? 0 : -1),
        ids: nextIds,
        names: nextNames,
        counts: nextCounts,
        seen: prevSeen,
        nextId,
        cur: activeForCur >= 0 ? curSem : (nextIds.length ? nextSems[nextIds[0]] : curSem),
        sems: nextSems,
      };
      timetable = meta.active >= 0 ? _loadSheet(activeId()) : [];
      _saveMetaNow();

      wishlist = _validateStoredEntries(merged.wishlist, "synced wishlist");
      _storeWrite(WISHLIST_KEY, wishlist);

      const gs = (merged.gradState && typeof merged.gradState === "object") ? merged.gradState : {};
      const remappedPicks = {};
      if (gs.picksByMergedIdx && typeof gs.picksByMergedIdx === "object") {
        for (const [sem, mIdx] of Object.entries(gs.picksByMergedIdx)) {
          if (assignedIds[mIdx] != null) remappedPicks[sem] = assignedIds[mIdx];
        }
      }
      _gradState = {
        picks: remappedPicks,
        list: _sanitizeGradList(gs.list),
        eng: _sanitizeBoolMap(gs.eng),
        tepsExempt: _sanitizeBoolMap(gs.tepsExempt),
      };
      _storeWrite(GRAD_STATE_KEY, _gradState);

      _gradAreaOv = _sanitizeStringMap(merged.gradGyArea);
      _storeWrite(GRAD_AREA_KEY, _gradAreaOv);

      const cleanSemDates = _sanitizeSemDates(merged.semDates);
      if (Object.keys(cleanSemDates).length) {
        try { localStorage.setItem(SEM_DATES_KEY, JSON.stringify(cleanSemDates)); } catch { /* ignore */ }
      }

      renderSheetsNow();
      renderTTNow();
      refreshCardStatesNow();
      applySemesterDates();
      if ($(".page.active")?.dataset.page === "grad") renderGrad();
      return assignedIds;
    } finally {
      _applyingRemote = false;
    }
  },
  onLocalChange(fn) { _accountListeners.push(fn); },
  notify(msg) { notify(msg); },
  confirm(msg, opts) { return askConfirmModal(msg, opts); },
  get whenReady() { return _filtersReady; },
};

// loader.js injects the partials and then appends this script, so the DOM is
// already parsed by now — run init immediately (don't wait for DOMContentLoaded).
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
