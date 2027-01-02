"use strict";
// Mount the HTML partials listed in #app[data-partials] (comma-separated, in order),
// then load app.js and account.js as external scripts (compatible with strict CSP).
(async () => {
  const mount = document.getElementById("app");
  const parts = (mount.dataset.partials || "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const get = (url) => fetch(url, { cache: "no-cache" })
    .then((r) => (r.ok ? r.text() : null))
    .catch(() => null);   // optional partial unavailable (e.g. dev.html on a static host)
  const html = await Promise.all(parts.map(get));
  for (const h of html) if (h != null) mount.insertAdjacentHTML("beforeend", h);
  const v = window.__ASSET_VER || Date.now();
  for (const src of ["app.js", "account.js"]) {
    const s = document.createElement("script");
    s.src = `${src}?v=${v}`;
    s.async = false;   // preserve execution order: app.js before account.js
    document.body.appendChild(s);
  }
})();
