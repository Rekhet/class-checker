"use strict";
// Minimal offline-capable Service Worker for SNU Class Checker (same-origin GET only).
// Strategy: network-first with cache fallback so fresh deployments and live enrollment
// counts always win online, while saved timetables and visited semester data stay usable offline.
// Never intercepts cross-origin calls (Supabase Auth/PostgREST, Google OAuth, CDNs, Workers).

const SHELL_CACHE = "snu-cc-shell-v1";
const DATA_CACHE = "snu-cc-data-v1";
const ACTIVE_CACHES = new Set([SHELL_CACHE, DATA_CACHE]);

const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./styles.css",
  "./theme-init.js",
  "./boot.js",
  "./config.js",
  "./loader.js",
  "./app.js",
  "./account.js",
  "./class-checker.svg",
  "./manifest.webmanifest",
  "./partials/main.html",
  "./partials/explore.html",
  "./partials/trend.html",
  "./partials/rooms.html",
  "./partials/grad.html",
  "./partials/legal.html",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => Promise.allSettled(PRECACHE_URLS.map((u) => cache.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !ACTIVE_CACHES.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function _cacheKey(url) {
  // Normalize ?v=<timestamp> cache-buster on shell scripts so offline lookups hit the cached copy.
  const u = new URL(url.href);
  if (u.searchParams.has("v") && u.searchParams.size === 1) u.search = "";
  return u.href;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept or cache OAuth callbacks or local dev API endpoints.
  if (url.searchParams.has("code") || url.searchParams.has("error") || url.pathname.startsWith("/api/")) return;

  const isData = /\/data\/.+\.json$/i.test(url.pathname);
  const cacheName = isData ? DATA_CACHE : SHELL_CACHE;
  const key = _cacheKey(url);

  event.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.ok && resp.type === "basic") {
          const copy = resp.clone();
          caches.open(cacheName).then((c) => c.put(key, copy)).catch(() => {});
        }
        return resp;
      })
      .catch(async () => {
        const hit = await caches.match(key);
        if (hit) return hit;
        if (req.mode === "navigate") {
          return (await caches.match("./index.html")) || (await caches.match("./")) || Response.error();
        }
        return Response.error();
      }),
  );
});
