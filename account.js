"use strict";
// Hardened Supabase Auth (Google OAuth PKCE) + PostgREST RLS account sync.
// Zero external CDN dependencies; opt-in via window.ACCOUNT_SYNC.enabled.
(function () {
  const SESSION_KEY = "snu_account_session_v1";
  const LINKS_KEY = "snu_account_links_v1";       // { localId: remoteUuid }
  const DELETED_KEY = "snu_account_deleted_v1";   // [remoteUuid, ...] explicit tombstones
  const PKCE_KEY = "snu_account_pkce_v1";
  const SYNC_DEBOUNCE_MS = 1500;
  const FETCH_TIMEOUT_MS = 12000;
  const PKCE_TTL_MS = 10 * 60 * 1000;
  const MAX_SYNC_SHEETS = 40;
  const DELETE_CHUNK_SIZE = 50;
  const MAX_RETRIES = 5;
  const RETRY_BASE_MS = 2000;
  const RETRY_MAX_MS = 60000;

  let _cfg = null;
  let _session = null;           // { access_token, refresh_token, expires_at, user:{id,email,name} }
  let _links = {};               // { [localId]: remoteUuid }
  let _deletedIds = [];          // remote UUIDs explicitly deleted on this device
  let _syncTimer = null;
  let _syncing = false;
  let _dirty = false;
  let _retryCount = 0;
  let _capWarned = false;
  let _lastPushedSig = "";
  let _lastStatus = "";          // "", "syncing", "synced", "offline", "error"
  let _refreshPromise = null;

  function _readConfig() {
    const raw = window.ACCOUNT_SYNC;
    if (!raw || raw.enabled !== true) return null;
    const supabaseUrl = String(raw.supabaseUrl || "").trim().replace(/\/+$/, "");
    const publishableKey = String(raw.publishableKey || "").trim();
    if (!supabaseUrl || !publishableKey) return null;
    return { supabaseUrl, publishableKey };
  }

  function _loadJson(store, key, fallback) {
    try {
      const v = JSON.parse(store.getItem(key));
      return v && typeof v === "object" ? v : fallback;
    } catch { return fallback; }
  }
  function _saveJson(store, key, val) {
    try {
      if (val == null) store.removeItem(key);
      else store.setItem(key, JSON.stringify(val));
    } catch { /* private mode / quota */ }
  }

  function _loadDeletedIds() {
    const raw = _loadJson(localStorage, DELETED_KEY, []);
    return Array.isArray(raw) ? [...new Set(raw.filter((x) => typeof x === "string" && x.length > 0))] : [];
  }
  function _saveDeletedIds() {
    _saveJson(localStorage, DELETED_KEY, _deletedIds.length ? _deletedIds : null);
  }

  function _uuid() {
    if (crypto?.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function _base64Url(bytes) {
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function _pkcePair() {
    if (!crypto?.subtle?.digest) throw new Error("WebCrypto unavailable");
    const raw = new Uint8Array(32);
    crypto.getRandomValues(raw);
    const verifier = _base64Url(raw);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: _base64Url(new Uint8Array(digest)) };
  }

  async function _fetchWithTimeout(url, init = {}) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
    try {
      return await fetch(url, ctrl ? { ...init, signal: ctrl.signal } : init);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function _parseSession(raw) {
    if (!raw || typeof raw !== "object" || typeof raw.access_token !== "string" || !raw.access_token) return null;
    const user = raw.user && typeof raw.user === "object" ? raw.user : {};
    const uid = String(user.id || "").trim();
    if (!uid) return null;
    const expiresAt = typeof raw.expires_at === "number"
      ? raw.expires_at
      : Math.floor(Date.now() / 1000) + (Number(raw.expires_in) || 3600);
    return {
      access_token: raw.access_token,
      refresh_token: typeof raw.refresh_token === "string" ? raw.refresh_token : "",
      expires_at: expiresAt,
      user: {
        id: uid,
        email: String(user.email || ""),
        name: String(user.user_metadata?.full_name || user.user_metadata?.name || user.email || ""),
      },
    };
  }

  async function _doRefreshUnderLock() {
    // Re-read storage inside the cross-tab lock: another tab may have just rotated the token.
    const latest = _parseSession(_loadJson(localStorage, SESSION_KEY, null));
    const now = Math.floor(Date.now() / 1000);
    if (latest && latest.expires_at - 60 > now) {
      _session = latest;
      return _session.access_token;
    }
    if (latest) _session = latest;
    if (!_session) return null;
    if (!_session.refresh_token) {
      _clearSession(true, "로그인 세션이 만료되었습니다. 다시 로그인해 주세요.");
      return null;
    }
    const r = await _fetchWithTimeout(`${_cfg.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: _cfg.publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: _session.refresh_token }),
    });
    if (!r.ok) {
      if (r.status === 400 || r.status === 401) {
        _clearSession(true, "로그인 세션이 만료되었습니다. 다시 로그인해 주세요.");
        return null;
      }
      const err = new Error(`token refresh HTTP ${r.status}`);
      err.status = r.status;
      throw err;
    }
    const parsed = _parseSession(await r.json());
    if (!parsed) throw new Error("invalid refreshed session");
    _session = parsed;
    _saveJson(localStorage, SESSION_KEY, _session);
    return _session.access_token;
  }

  async function _ensureToken() {
    if (!_cfg || !_session) return null;
    const now = Math.floor(Date.now() / 1000);
    if (_session.expires_at - 60 > now) return _session.access_token;
    if (!_refreshPromise) {
      const run = () => (navigator?.locks?.request
        ? navigator.locks.request("snu_account_refresh_v1", _doRefreshUnderLock)
        : _doRefreshUnderLock());
      _refreshPromise = run().finally(() => { _refreshPromise = null; });
    }
    return _refreshPromise;
  }

  async function _rest(path, { method = "GET", body, prefer } = {}) {
    const token = await _ensureToken();
    if (!token) {
      const err = new Error("not signed in");
      err.status = 401;
      throw err;
    }
    const headers = {
      apikey: _cfg.publishableKey,
      Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    const r = await _fetchWithTimeout(`${_cfg.supabaseUrl}/rest/v1/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!r.ok) {
      let code = "";
      try {
        const txt = await r.text();
        const j = txt ? JSON.parse(txt) : null;
        if (j && typeof j.code === "string") code = j.code;
      } catch { /* ignore body parse failure */ }
      const err = new Error(`rest ${method} ${path} HTTP ${r.status}`);
      err.status = r.status;
      err.code = code;
      throw err;
    }
    if (r.status === 204) return null;
    const txt = await r.text();
    return txt ? JSON.parse(txt) : null;
  }

  // ---------- pure merge helpers (unit-testable) ----------
  function _entrySig(c) {
    if (!c || typeof c !== "object") return "";
    return c.manual
      ? `M|${c.name || ""}|${JSON.stringify(c.slots || [])}`
      : `${c.year || ""}|${c.term || ""}|${c.sbjt_cd || ""}|${c.lt_no || ""}`;
  }
  function _sheetContentSig(semester, classes) {
    return `${semester || ""}::${(classes || []).map(_entrySig).sort().join(",")}`;
  }
  function _dedupeName(base, usedNames) {
    const clean = (base || "시간표").trim() || "시간표";
    if (!usedNames.has(clean)) { usedNames.add(clean); return clean; }
    let cand = `${clean} (기기)`;
    let n = 2;
    while (usedNames.has(cand)) cand = `${clean} (기기 ${n++})`;
    usedNames.add(cand);
    return cand;
  }
  function _hasRealGradList(arr) {
    return Array.isArray(arr) && arr.some((e) => e && typeof e === "object" && String(e.major || "").trim());
  }

  /**
   * Merge local sheets and remote sheets per semester:
   * - Explicitly tombstoned remote UUIDs are excluded so offline deletions never resurrect.
   * - Linked sheets (matching remoteId) reuse directly when identical; if diverged while
   *   signed out, keep remote AND preserve local non-empty copy with " (기기)".
   * - Identical-content unlinked sheets in the same semester link instead of duplicating.
   * - Unmatched local sheets with >=1 class (or empty sheet if remote has none for that
   *   semester) are appended; name collisions within the semester get " (기기)".
   */
  function mergeAccountState(localSnap, remoteSheets, remoteProfile, linksMap = {}, deletedIds = []) {
    const localSheets = Array.isArray(localSnap?.sheets) ? localSnap.sheets : [];
    const rSheets = Array.isArray(remoteSheets) ? remoteSheets : [];
    const deletedSet = new Set(Array.isArray(deletedIds) ? deletedIds : []);

    const merged = [];
    const usedNamesBySem = new Map();      // sem -> Set<name>
    const remoteById = new Map();
    const remoteBySig = new Map();         // contentSig -> mergedIndex
    const oldLocalIdToMergedIdx = new Map();

    const namesOf = (sem) => {
      if (!usedNamesBySem.has(sem)) usedNamesBySem.set(sem, new Set());
      return usedNamesBySem.get(sem);
    };

    // 1) Seed all non-tombstoned remote sheets (preserving their names and remote UUIDs).
    for (const rs of rSheets) {
      if (!rs || deletedSet.has(String(rs.id))) continue;
      const sem = String(rs.semester || "");
      if (!sem) continue;
      const classes = Array.isArray(rs.classes) ? rs.classes : [];
      const name = _dedupeName(rs.name, namesOf(sem));
      const idx = merged.length;
      merged.push({ remoteId: String(rs.id), semester: sem, name, classes });
      remoteById.set(String(rs.id), idx);
      const sig = _sheetContentSig(sem, classes);
      if (!remoteBySig.has(sig)) remoteBySig.set(sig, idx);
    }

    // 2) Fold local sheets per semester.
    const remoteCountBySem = new Map();
    for (const s of merged) remoteCountBySem.set(s.semester, (remoteCountBySem.get(s.semester) || 0) + 1);

    for (const ls of localSheets) {
      const sem = String(ls.semester || "");
      if (!sem) continue;
      const classes = Array.isArray(ls.classes) ? ls.classes : [];
      const linkedRemoteId = linksMap[ls.localId] || ls.remoteId || null;
      const sig = _sheetContentSig(sem, classes);

      if (linkedRemoteId && remoteById.has(linkedRemoteId)) {
        const idx = remoteById.get(linkedRemoteId);
        if (_sheetContentSig(merged[idx].semester, merged[idx].classes) === sig) {
          oldLocalIdToMergedIdx.set(ls.localId, idx);
          continue;
        }
        if (classes.length > 0) {
          const newIdx = merged.length;
          merged.push({
            remoteId: _uuid(),
            semester: sem,
            name: _dedupeName(ls.name, namesOf(sem)),
            classes,
          });
          oldLocalIdToMergedIdx.set(ls.localId, newIdx);
        } else {
          oldLocalIdToMergedIdx.set(ls.localId, idx);
        }
        continue;
      }

      if (classes.length > 0 && remoteBySig.has(sig)) {
        oldLocalIdToMergedIdx.set(ls.localId, remoteBySig.get(sig));
        continue;
      }

      if (classes.length === 0 && (remoteCountBySem.get(sem) || 0) > 0) continue;

      const newIdx = merged.length;
      merged.push({
        remoteId: _uuid(),
        semester: sem,
        name: _dedupeName(ls.name, namesOf(sem)),
        classes,
      });
      oldLocalIdToMergedIdx.set(ls.localId, newIdx);
      remoteCountBySem.set(sem, (remoteCountBySem.get(sem) || 0) + 1);
    }

    // 3) Wishlist union by classKey (remote first, then local additions).
    const wishSeen = new Set();
    const wishlist = [];
    for (const src of [remoteProfile?.wishlist, localSnap?.wishlist]) {
      if (!Array.isArray(src)) continue;
      for (const c of src) {
        const k = _entrySig(c);
        if (!k || wishSeen.has(k)) continue;
        wishSeen.add(k);
        wishlist.push(c);
      }
    }

    // 4) Graduation state & semester dates union.
    const rpGrad = (remoteProfile?.grad_state && typeof remoteProfile.grad_state === "object") ? remoteProfile.grad_state : {};
    const lpGrad = (localSnap?.gradState && typeof localSnap.gradState === "object") ? localSnap.gradState : {};
    const list = _hasRealGradList(lpGrad.list)
      ? lpGrad.list
      : (_hasRealGradList(rpGrad.list) ? rpGrad.list : null);
    const eng = { ...(rpGrad.eng || {}), ...(lpGrad.eng || {}) };
    const tepsExempt = { ...(rpGrad.tepsExempt || {}), ...(lpGrad.tepsExempt || {}) };

    // Remap picks: remote picks are stored by remoteId; local picks by localId.
    const picksByMergedIdx = {};
    if (rpGrad.picks && typeof rpGrad.picks === "object") {
      for (const [sem, rid] of Object.entries(rpGrad.picks)) {
        if (remoteById.has(String(rid))) picksByMergedIdx[sem] = remoteById.get(String(rid));
      }
    }
    if (lpGrad.picks && typeof lpGrad.picks === "object") {
      for (const [sem, lid] of Object.entries(lpGrad.picks)) {
        if (oldLocalIdToMergedIdx.has(Number(lid))) picksByMergedIdx[sem] = oldLocalIdToMergedIdx.get(Number(lid));
      }
    }

    const gradGyArea = { ...(remoteProfile?.grad_gyarea || {}), ...(localSnap?.gradGyArea || {}) };
    const semDates = { ...(remoteProfile?.sem_dates || {}), ...(localSnap?.semDates || {}) };

    return {
      sheets: merged,
      wishlist,
      gradState: { list, eng, tepsExempt, picksByMergedIdx },
      gradGyArea,
      semDates,
    };
  }

  // ---------- sync lifecycle ----------
  function _isPermanent4xx(err) {
    const st = Number(err?.status || 0);
    return st >= 400 && st < 500 && st !== 408 && st !== 429;
  }

  async function _pullAndMerge() {
    const bridge = window._accountBridge;
    if (!bridge || !_session) return;
    _setStatus("syncing");
    try {
      const [remoteSheets, remoteProfiles] = await Promise.all([
        _rest("user_sheets?select=id,semester,name,classes,position,updated_at&order=semester.asc,position.asc"),
        _rest("user_profile_state?select=wishlist,grad_state,grad_gyarea,sem_dates,version,updated_at"),
      ]);
      const remoteProfile = Array.isArray(remoteProfiles) ? (remoteProfiles[0] || null) : null;
      const localSnap = bridge.getSnapshot();
      const merged = mergeAccountState(localSnap, remoteSheets, remoteProfile, _links, _deletedIds);
      const assignedIds = bridge.applySnapshot(merged);
      const nextLinks = {};
      merged.sheets.forEach((s, i) => {
        if (assignedIds[i] != null) nextLinks[assignedIds[i]] = s.remoteId;
      });
      _links = nextLinks;
      _saveJson(localStorage, LINKS_KEY, _links);
      _lastPushedSig = "";
      _retryCount = 0;
      await _pushCurrentState(true);
    } catch (e) {
      console.warn("account sync pull/merge failed:", e);
      _setStatus(navigator.onLine === false ? "offline" : "error");
    }
  }

  async function _pushCurrentState(force = false) {
    const bridge = window._accountBridge;
    if (!bridge || !_session || _syncing) return;
    if (navigator.onLine === false) {
      _dirty = true;
      _setStatus("offline");
      return;
    }
    _syncing = true;
    _dirty = false;
    _setStatus("syncing");
    try {
      const snap = bridge.getSnapshot();
      const posBySem = new Map();
      const rows = [];
      const nextLinks = {};
      for (const s of snap.sheets) {
        if (!s.semester) continue;
        const pos = posBySem.get(s.semester) || 0;
        posBySem.set(s.semester, pos + 1);
        const rid = _links[s.localId] || _uuid();
        nextLinks[s.localId] = rid;
        rows.push({
          id: rid,
          user_id: _session.user.id,
          semester: s.semester,
          name: ((s.name || "시간표").trim() || "시간표").slice(0, 120),
          classes: s.classes || [],
          position: pos,
        });
      }
      _links = nextLinks;
      _saveJson(localStorage, LINKS_KEY, _links);

      if (rows.length > MAX_SYNC_SHEETS) {
        if (!_capWarned) {
          _capWarned = true;
          bridge.notify(`클라우드 동기화는 최대 ${MAX_SYNC_SHEETS}개 시간표까지 지원됩니다. 사용하지 않는 시간표를 정리해 주세요.`);
        }
        _retryCount = 0;
        _setStatus("error");
        return;
      }
      _capWarned = false;

      // Translate grad_state.picks localId -> remoteId for cross-device portability.
      const remotePicks = {};
      for (const [sem, lid] of Object.entries(snap.gradState?.picks || {})) {
        if (_links[lid]) remotePicks[sem] = _links[lid];
      }
      const profileBody = {
        user_id: _session.user.id,
        wishlist: snap.wishlist || [],
        grad_state: {
          list: snap.gradState?.list ?? null,
          eng: snap.gradState?.eng || {},
          tepsExempt: snap.gradState?.tepsExempt || {},
          picks: remotePicks,
        },
        grad_gyarea: snap.gradGyArea || {},
        sem_dates: snap.semDates || {},
      };

      const sig = JSON.stringify({ rows, profile: profileBody, deleted: _deletedIds });
      if (!force && sig === _lastPushedSig) {
        _setStatus("synced");
        return;
      }

      // Delete ONLY explicitly tombstoned sheet UUIDs, chunked to avoid HTTP 414.
      // Never infer deletions from remote-minus-local (prevents wiping another device's new sheets).
      if (_deletedIds.length) {
        const remaining = [..._deletedIds];
        while (remaining.length) {
          const chunk = remaining.splice(0, DELETE_CHUNK_SIZE);
          const list = chunk.map((id) => encodeURIComponent(id)).join(",");
          await _rest(`user_sheets?id=in.(${list})`, { method: "DELETE" });
          const done = new Set(chunk);
          _deletedIds = _deletedIds.filter((id) => !done.has(id));
          _saveDeletedIds();
        }
      }

      if (rows.length) {
        await _rest("user_sheets", {
          method: "POST",
          body: rows,
          prefer: "resolution=merge-duplicates",
        });
      }

      await _rest("user_profile_state", {
        method: "POST",
        body: profileBody,
        prefer: "resolution=merge-duplicates",
      });

      _lastPushedSig = JSON.stringify({ rows, profile: profileBody, deleted: _deletedIds });
      _retryCount = 0;
      _setStatus("synced");
    } catch (e) {
      console.warn("account sync push failed:", e);
      if (navigator.onLine === false) {
        _dirty = true;
        _setStatus("offline");
      } else if (_isPermanent4xx(e)) {
        // Never spin on permanent 4xx / DB constraint errors (prevents self-DDoS).
        _dirty = false;
        _retryCount = 0;
        _setStatus("error");
        if (e.code === "P0001") {
          bridge.notify(`클라우드 동기화는 최대 ${MAX_SYNC_SHEETS}개 시간표까지 지원됩니다. 사용하지 않는 시간표를 정리해 주세요.`);
        }
      } else {
        _dirty = true;
        _setStatus("error");
        if (_retryCount < MAX_RETRIES) {
          const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (2 ** _retryCount));
          const delay = Math.round(base * (0.8 + Math.random() * 0.4));
          _retryCount += 1;
          clearTimeout(_syncTimer);
          _syncTimer = setTimeout(() => { _pushCurrentState(); }, delay);
        }
      }
    } finally {
      _syncing = false;
      // Only re-schedule immediately if a brand-new local edit arrived while this push succeeded.
      if (_dirty && _session && _lastStatus === "synced") _schedulePush();
    }
  }

  function _schedulePush() {
    if (!_session) return;
    _dirty = true;
    _retryCount = 0;
    if (navigator.onLine === false) {
      _setStatus("offline");
      return;
    }
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(() => { _pushCurrentState(); }, SYNC_DEBOUNCE_MS);
  }

  // ---------- OAuth PKCE ----------
  async function startGoogleLogin() {
    if (!_cfg) return;
    if (!crypto?.subtle?.digest) {
      window._accountBridge?.notify("HTTPS 환경에서만 Google 로그인을 사용할 수 있습니다.");
      return;
    }
    const { verifier, challenge } = await _pkcePair();
    _saveJson(sessionStorage, PKCE_KEY, { verifier, createdAt: Date.now() });
    const redirectTo = `${location.origin}${location.pathname}`;
    const url = `${_cfg.supabaseUrl}/auth/v1/authorize?provider=google`
      + `&redirect_to=${encodeURIComponent(redirectTo)}`
      + `&code_challenge=${encodeURIComponent(challenge)}`
      + `&code_challenge_method=S256`;
    location.assign(url);
  }

  async function _handleOAuthCallback() {
    if (!_cfg) return false;
    const params = new URLSearchParams(location.search);
    const code = params.get("code");
    const oauthErr = params.get("error");
    if (!code && !oauthErr) return false;
    const saved = _loadJson(sessionStorage, PKCE_KEY, null);
    _saveJson(sessionStorage, PKCE_KEY, null);
    // Clean OAuth parameters from the address bar immediately so reloads don't re-submit.
    params.delete("code");
    params.delete("state");
    params.delete("error");
    params.delete("error_description");
    const clean = `${location.pathname}${params.toString() ? "?" + params.toString() : ""}${location.hash || ""}`;
    history.replaceState(null, "", clean);
    if (oauthErr) {
      window._accountBridge?.notify("로그인이 취소되었거나 실패했습니다.");
      return false;
    }
    if (!saved?.verifier) return false;
    if (typeof saved.createdAt === "number" && Date.now() - saved.createdAt > PKCE_TTL_MS) {
      window._accountBridge?.notify("로그인 요청 시간이 만료되었습니다. 다시 시도해 주세요.");
      return false;
    }
    try {
      const r = await _fetchWithTimeout(`${_cfg.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
        method: "POST",
        headers: { apikey: _cfg.publishableKey, "Content-Type": "application/json" },
        body: JSON.stringify({ auth_code: code, code_verifier: saved.verifier }),
      });
      if (!r.ok) throw new Error(`pkce exchange HTTP ${r.status}`);
      const parsed = _parseSession(await r.json());
      if (!parsed) throw new Error("empty session");
      _session = parsed;
      _saveJson(localStorage, SESSION_KEY, _session);
      return true;
    } catch (e) {
      console.error("OAuth PKCE callback failed:", e);
      window._accountBridge?.notify("로그인 처리에 실패했습니다. 다시 시도해 주세요.");
      return false;
    }
  }

  function _clearSession(notifyUser, message) {
    clearTimeout(_syncTimer);
    _session = null;
    _dirty = false;
    _retryCount = 0;
    _lastPushedSig = "";
    _links = {};
    _deletedIds = [];
    _saveJson(localStorage, SESSION_KEY, null);
    _saveJson(localStorage, LINKS_KEY, null);
    _saveDeletedIds();
    _setStatus("");
    if (notifyUser) {
      window._accountBridge?.notify(message || "로그아웃했습니다. 이 기기의 시간표는 그대로 유지됩니다.");
    }
  }

  async function logout() {
    let token = _session?.access_token || null;
    if (_cfg && _session) {
      try { token = (await _ensureToken()) || token; } catch { /* best-effort */ }
    }
    _clearSession(true);
    if (_cfg && token) {
      try {
        await _fetchWithTimeout(`${_cfg.supabaseUrl}/auth/v1/logout?scope=local`, {
          method: "POST",
          headers: { apikey: _cfg.publishableKey, Authorization: `Bearer ${token}` },
        });
      } catch { /* best-effort */ }
    }
  }

  async function deleteAccount() {
    if (!_cfg || !_session) return;
    const bridge = window._accountBridge;
    const ok = bridge?.confirm
      ? await bridge.confirm("계정과 서버 동기화 데이터를 영구 삭제할까요?", {
          title: "계정 삭제",
          detail: "서버에 저장된 시간표·찜·졸업요건 및 계정 정보가 즉시 파기되며 되돌릴 수 없습니다. 이 기기에 저장된 시간표는 유지됩니다.",
          okLabel: "영구 삭제",
          danger: true,
        })
      : false;
    if (!ok) return;
    try {
      await _rest("rpc/delete_my_account", { method: "POST", body: {} });
      _clearSession(true, "계정 및 서버 동기화 데이터를 삭제했습니다. 이 기기의 시간표는 유지됩니다.");
    } catch (e) {
      console.error("account deletion failed:", e);
      bridge?.notify("계정 삭제에 실패했습니다. 잠시 후 다시 시도해 주세요.");
    }
  }

  // ---------- header UI ----------
  function _setStatus(st) {
    _lastStatus = st;
    _renderHeader();
  }

  function _renderHeader() {
    const box = document.getElementById("accountBox");
    if (!box) return;
    if (!_cfg) { box.hidden = true; box.replaceChildren(); return; }
    box.hidden = false;
    box.replaceChildren();

    if (!_session) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "accountLoginBtn";
      btn.className = "acct-btn";
      btn.textContent = "로그인";
      btn.title = "Google 계정으로 시간표·찜·졸업요건 동기화 (개인정보처리방침 적용)";
      btn.onclick = startGoogleLogin;
      box.append(btn);
      return;
    }

    const label = _session.user.email || _session.user.name || "계정";
    const statusText = _lastStatus === "synced" ? "동기화됨"
      : _lastStatus === "offline" ? "오프라인 · 로컬 저장"
      : _lastStatus === "error" ? "동기화 재시도 필요"
      : "동기화 중…";

    const pill = document.createElement("span");
    pill.id = "accountStatus";
    pill.className = `acct-status is-${_lastStatus || "syncing"}`;
    pill.textContent = statusText;
    pill.title = label;

    const syncBtn = document.createElement("button");
    syncBtn.type = "button";
    syncBtn.id = "accountSyncBtn";
    syncBtn.className = "acct-btn";
    syncBtn.textContent = "동기화";
    syncBtn.title = `${label} · 지금 동기화`;
    syncBtn.onclick = () => _pullAndMerge();

    const outBtn = document.createElement("button");
    outBtn.type = "button";
    outBtn.id = "accountLogoutBtn";
    outBtn.className = "acct-btn";
    outBtn.textContent = "로그아웃";
    outBtn.title = "로그아웃 (이 기기 시간표 유지)";
    outBtn.onclick = logout;

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.id = "accountDeleteBtn";
    delBtn.className = "acct-btn acct-danger";
    delBtn.textContent = "계정 삭제";
    delBtn.title = "계정 및 서버 동기화 데이터 영구 삭제";
    delBtn.onclick = deleteAccount;

    box.append(pill, syncBtn, outBtn, delBtn);
  }

  async function initAccountSync() {
    _cfg = _readConfig();
    _renderHeader();
    if (!_cfg) return;

    _links = _loadJson(localStorage, LINKS_KEY, {});
    _deletedIds = _loadDeletedIds();
    _session = _parseSession(_loadJson(localStorage, SESSION_KEY, null));

    const loggedInNow = await _handleOAuthCallback();
    _renderHeader();

    window._accountBridge?.onLocalChange((ev) => {
      if (!_session) return;
      if (ev && Array.isArray(ev.deletedIds) && ev.deletedIds.length) {
        let changed = false;
        for (const lid of ev.deletedIds) {
          const rid = _links[lid];
          if (rid) {
            if (!_deletedIds.includes(rid)) _deletedIds.push(rid);
            delete _links[lid];
            changed = true;
          }
        }
        if (changed) {
          _saveJson(localStorage, LINKS_KEY, _links);
          _saveDeletedIds();
        }
      }
      _schedulePush();
    });

    // Synchronize token rotations / logouts / tombstones across open tabs in the same browser.
    window.addEventListener("storage", (ev) => {
      if (ev.key === SESSION_KEY) {
        const next = _parseSession(_loadJson(localStorage, SESSION_KEY, null));
        const had = !!_session;
        _session = next;
        if (!next && had) {
          clearTimeout(_syncTimer);
          _dirty = false;
          _links = {};
          _deletedIds = [];
          _setStatus("");
        } else {
          _renderHeader();
        }
      } else if (ev.key === LINKS_KEY) {
        _links = _loadJson(localStorage, LINKS_KEY, {});
      } else if (ev.key === DELETED_KEY) {
        _deletedIds = _loadDeletedIds();
      }
    });

    window.addEventListener("online", () => {
      if (_session && (_dirty || _lastStatus === "offline" || _lastStatus === "error")) {
        _retryCount = 0;
        _pushCurrentState();
      }
    });

    if (_session) {
      if (window._accountBridge?.whenReady) {
        try { await window._accountBridge.whenReady; } catch { /* proceed */ }
      }
      await _pullAndMerge();
      if (loggedInNow) window._accountBridge?.notify("로그인 완료 · 기기 시간표와 계정을 병합했습니다.");
    }
  }

  window.ClassCheckerAccount = {
    init: initAccountSync,
    mergeAccountState,
    startGoogleLogin,
    logout,
    deleteAccount,
    syncNow: _pullAndMerge,
    getState: () => ({
      enabled: !!_cfg,
      signedIn: !!_session,
      status: _lastStatus,
      links: { ..._links },
      deletedIds: [..._deletedIds],
    }),
  };

  if (window._accountBridge) initAccountSync();
})();
