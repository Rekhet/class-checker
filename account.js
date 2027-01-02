"use strict";
// Minimal Supabase Auth (Google OAuth PKCE) + PostgREST RLS account sync.
// Zero external CDN dependencies; opt-in via window.ACCOUNT_SYNC.enabled.
(function () {
  const SESSION_KEY = "snu_account_session_v1";
  const LINKS_KEY = "snu_account_links_v1";      // { localId: remoteUuid }
  const PKCE_KEY = "snu_account_pkce_v1";
  const SYNC_DEBOUNCE_MS = 1500;
  const FETCH_TIMEOUT_MS = 12000;

  let _cfg = null;
  let _session = null;           // { access_token, refresh_token, expires_at, user:{id,email,name} }
  let _links = {};               // { [localId]: remoteUuid }
  let _syncTimer = null;
  let _syncing = false;
  let _dirty = false;
  let _lastStatus = "";          // "", "syncing", "synced", "offline", "error"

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
    if (!raw || typeof raw !== "object" || typeof raw.access_token !== "string") return null;
    const user = raw.user && typeof raw.user === "object" ? raw.user : {};
    const expiresAt = typeof raw.expires_at === "number"
      ? raw.expires_at
      : Math.floor(Date.now() / 1000) + (Number(raw.expires_in) || 3600);
    return {
      access_token: raw.access_token,
      refresh_token: typeof raw.refresh_token === "string" ? raw.refresh_token : "",
      expires_at: expiresAt,
      user: {
        id: String(user.id || ""),
        email: String(user.email || ""),
        name: String(user.user_metadata?.full_name || user.user_metadata?.name || user.email || ""),
      },
    };
  }

  async function _ensureToken() {
    if (!_cfg || !_session) return null;
    const now = Math.floor(Date.now() / 1000);
    if (_session.expires_at - 60 > now) return _session.access_token;
    if (!_session.refresh_token) return _session.access_token;
    const r = await _fetchWithTimeout(`${_cfg.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: _cfg.publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: _session.refresh_token }),
    });
    if (!r.ok) {
      if (r.status === 400 || r.status === 401) {
        _clearSession(false);
        return null;
      }
      throw new Error(`token refresh HTTP ${r.status}`);
    }
    const parsed = _parseSession(await r.json());
    if (!parsed) throw new Error("invalid refreshed session");
    _session = parsed;
    _saveJson(localStorage, SESSION_KEY, _session);
    return _session.access_token;
  }

  async function _rest(path, { method = "GET", body, prefer } = {}) {
    const token = await _ensureToken();
    if (!token) throw new Error("not signed in");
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
    if (!r.ok) throw new Error(`rest ${method} ${path} HTTP ${r.status}`);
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

  /**
   * Merge local sheets and remote sheets per semester:
   * - Linked sheets (matching remoteId) keep local edits if dirty or remote if fresh
   *   (on initial login merge: if content differs, keep remote AND keep local with "(기기)").
   * - Identical-content unlinked sheets in the same semester link instead of duplicating.
   * - Unmatched local sheets with >=1 class (or empty sheet if remote has none for that
   *   semester) are appended; name collisions within the semester get " (기기)".
   */
  function mergeAccountState(localSnap, remoteSheets, remoteProfile, linksMap = {}) {
    const localSheets = Array.isArray(localSnap?.sheets) ? localSnap.sheets : [];
    const rSheets = Array.isArray(remoteSheets) ? remoteSheets : [];

    const merged = [];
    const usedNamesBySem = new Map();      // sem -> Set<name>
    const remoteById = new Map();
    const remoteBySig = new Map();         // contentSig -> mergedIndex
    const oldLocalIdToMergedIdx = new Map();

    const namesOf = (sem) => {
      if (!usedNamesBySem.has(sem)) usedNamesBySem.set(sem, new Set());
      return usedNamesBySem.get(sem);
    };

    // 1) Seed all remote sheets (preserving their names and remote UUIDs).
    for (const rs of rSheets) {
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
        // Same linked sheet & identical content -> reuse directly.
        if (_sheetContentSig(merged[idx].semester, merged[idx].classes) === sig) {
          oldLocalIdToMergedIdx.set(ls.localId, idx);
          continue;
        }
        // Linked sheet diverged while signed out: keep remote AND preserve local copy with "(기기)".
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

      // Unlinked sheet with exact same content as an existing remote sheet -> link without duplicating.
      if (classes.length > 0 && remoteBySig.has(sig)) {
        oldLocalIdToMergedIdx.set(ls.localId, remoteBySig.get(sig));
        continue;
      }

      // Skip default empty local sheet if remote already has sheets for that semester.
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
    const list = (Array.isArray(lpGrad.list) && lpGrad.list.length)
      ? lpGrad.list
      : (Array.isArray(rpGrad.list) ? rpGrad.list : null);
    const eng = { ...(rpGrad.eng || {}), ...(lpGrad.eng || {}) };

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

    return { sheets: merged, wishlist, gradState: { list, eng, picksByMergedIdx }, gradGyArea, semDates };
  }

  // ---------- sync lifecycle ----------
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
      const merged = mergeAccountState(localSnap, remoteSheets, remoteProfile, _links);
      const assignedIds = bridge.applySnapshot(merged);
      const nextLinks = {};
      merged.sheets.forEach((s, i) => {
        if (assignedIds[i] != null) nextLinks[assignedIds[i]] = s.remoteId;
      });
      _links = nextLinks;
      _saveJson(localStorage, LINKS_KEY, _links);
      await _pushCurrentState(remoteSheets || []);
      _setStatus("synced");
    } catch (e) {
      console.warn("account sync pull/merge failed:", e);
      _setStatus(navigator.onLine === false ? "offline" : "error");
    }
  }

  async function _pushCurrentState(knownRemoteSheets = null) {
    const bridge = window._accountBridge;
    if (!bridge || !_session || _syncing) return;
    _syncing = true;
    _dirty = false;
    _setStatus("syncing");
    try {
      const snap = bridge.getSnapshot();
      const posBySem = new Map();
      const rows = [];
      const activeRemoteIds = new Set();
      const nextLinks = {};
      for (const s of snap.sheets) {
        if (!s.semester) continue;
        const pos = posBySem.get(s.semester) || 0;
        posBySem.set(s.semester, pos + 1);
        const rid = _links[s.localId] || _uuid();
        nextLinks[s.localId] = rid;
        activeRemoteIds.add(rid);
        rows.push({
          id: rid,
          user_id: _session.user.id,
          semester: s.semester,
          name: (s.name || "시간표").slice(0, 120),
          classes: s.classes || [],
          position: pos,
        });
      }
      _links = nextLinks;
      _saveJson(localStorage, LINKS_KEY, _links);

      // Delete sheets removed locally since last sync.
      const prevRemote = knownRemoteSheets
        || await _rest("user_sheets?select=id");
      const toDelete = (Array.isArray(prevRemote) ? prevRemote : [])
        .map((r) => String(r.id))
        .filter((id) => !activeRemoteIds.has(id));
      if (toDelete.length) {
        const list = toDelete.map((id) => encodeURIComponent(id)).join(",");
        await _rest(`user_sheets?id=in.(${list})`, { method: "DELETE" });
      }
      if (rows.length) {
        await _rest("user_sheets", {
          method: "POST",
          body: rows,
          prefer: "resolution=merge-duplicates",
        });
      }

      // Translate grad_state.picks localId -> remoteId for cross-device portability.
      const remotePicks = {};
      for (const [sem, lid] of Object.entries(snap.gradState?.picks || {})) {
        if (_links[lid]) remotePicks[sem] = _links[lid];
      }
      await _rest("user_profile_state", {
        method: "POST",
        body: {
          user_id: _session.user.id,
          wishlist: snap.wishlist || [],
          grad_state: {
            list: snap.gradState?.list ?? null,
            eng: snap.gradState?.eng || {},
            picks: remotePicks,
          },
          grad_gyarea: snap.gradGyArea || {},
          sem_dates: snap.semDates || {},
        },
        prefer: "resolution=merge-duplicates",
      });
      _setStatus("synced");
    } catch (e) {
      console.warn("account sync push failed:", e);
      _dirty = true;
      _setStatus(navigator.onLine === false ? "offline" : "error");
    } finally {
      _syncing = false;
      if (_dirty && _session) _schedulePush();
    }
  }

  function _schedulePush() {
    if (!_session) return;
    _dirty = true;
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(() => { _pushCurrentState(); }, SYNC_DEBOUNCE_MS);
  }

  // ---------- OAuth PKCE ----------
  async function startGoogleLogin() {
    if (!_cfg) return;
    const { verifier, challenge } = await _pkcePair();
    _saveJson(sessionStorage, PKCE_KEY, { verifier, createdAt: Date.now() });
    const redirectTo = `${location.origin}${location.pathname}`;
    const url = `${_cfg.supabaseUrl}/auth/v1/authorize?provider=google`
      + `&redirect_to=${encodeURIComponent(redirectTo)}`
      + `&code_challenge=${encodeURIComponent(challenge)}`
      + `&code_challenge_method=s256`;
    location.assign(url);
  }

  async function _handleOAuthCallback() {
    if (!_cfg) return false;
    const params = new URLSearchParams(location.search);
    const code = params.get("code");
    if (!code) return false;
    const saved = _loadJson(sessionStorage, PKCE_KEY, null);
    _saveJson(sessionStorage, PKCE_KEY, null);
    // Clean ?code= from the address bar immediately so reloads don't re-submit it.
    params.delete("code");
    params.delete("state");
    const clean = `${location.pathname}${params.toString() ? "?" + params.toString() : ""}${location.hash || ""}`;
    history.replaceState(null, "", clean);
    if (!saved?.verifier) return false;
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

  function _clearSession(notifyUser) {
    clearTimeout(_syncTimer);
    _session = null;
    _dirty = false;
    _links = {};
    _saveJson(localStorage, SESSION_KEY, null);
    _saveJson(localStorage, LINKS_KEY, null);
    _setStatus("");
    if (notifyUser) window._accountBridge?.notify("로그아웃했습니다. 이 기기의 시간표는 그대로 유지됩니다.");
  }

  async function logout() {
    const token = _session?.access_token;
    _clearSession(true);
    if (_cfg && token) {
      try {
        await _fetchWithTimeout(`${_cfg.supabaseUrl}/auth/v1/logout`, {
          method: "POST",
          headers: { apikey: _cfg.publishableKey, Authorization: `Bearer ${token}` },
        });
      } catch { /* best-effort */ }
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
      btn.title = "Google 계정으로 시간표·찜·졸업요건 동기화";
      btn.onclick = startGoogleLogin;
      box.append(btn);
      return;
    }

    const label = _session.user.email || _session.user.name || "계정";
    const statusText = _lastStatus === "syncing" ? "동기화 중…"
      : _lastStatus === "offline" ? "오프라인 · 로컬 저장"
      : _lastStatus === "error" ? "동기화 재시도 필요"
      : "동기화됨";

    const pill = document.createElement("span");
    pill.id = "accountStatus";
    pill.className = `acct-status is-${_lastStatus || "synced"}`;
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

    box.append(pill, syncBtn, outBtn);
  }

  async function initAccountSync() {
    _cfg = _readConfig();
    _renderHeader();
    if (!_cfg) return;

    _links = _loadJson(localStorage, LINKS_KEY, {});
    _session = _parseSession(_loadJson(localStorage, SESSION_KEY, null));

    const loggedInNow = await _handleOAuthCallback();
    _renderHeader();

    window._accountBridge?.onLocalChange(() => {
      if (_session) _schedulePush();
    });
    window.addEventListener("online", () => {
      if (_session && (_dirty || _lastStatus === "offline" || _lastStatus === "error")) _pushCurrentState();
    });

    if (_session) {
      await _pullAndMerge();
      if (loggedInNow) window._accountBridge?.notify("로그인 완료 · 기기 시간표와 계정을 병합했습니다.");
    }
  }

  window.ClassCheckerAccount = {
    init: initAccountSync,
    mergeAccountState,
    startGoogleLogin,
    logout,
    syncNow: _pullAndMerge,
    getState: () => ({ enabled: !!_cfg, signedIn: !!_session, status: _lastStatus, links: { ..._links } }),
  };

  if (window._accountBridge) initAccountSync();
})();
