/* ==========================================================================
   sw.js — cache-first service worker. Full offline after the first load.
   Bump CACHE_VERSION whenever a precached file changes.
   ========================================================================== */

// v3 (2026-08-07): entries.js added; deletable rows, weight fix, scroll reset.
// v4 (2026-08-09): wave A — configurable day boundary (calc.dayKeyAt), RTL time axis.
//                  wave C — per-exercise notes, wake lock + audio recovery, no dbl-tap zoom.
//                  wave B — per-100g food items, protein as a first-class field,
//                           frequency+recency picker, schema v1→v2 migration.
//                  Every one of those touches a precached file — hence the bump.
// v5 (2026-08-10): time axis back to LEFT→RIGHT — Noam ruled on it after seeing
//                  v4 with his real data. 7-day bars are now ONE solid bar per
//                  day (the daily total), not one slice per logged meal.
// An installed PWA is cache-first — a file that is not listed here, or a version
// that is not bumped, means Noam's phone keeps running yesterday's app.
const CACHE_VERSION = 'mass-v5';

const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/css/app.css',
  './assets/js/main.js',
  './assets/js/store.js',
  './assets/js/sync.js',
  './assets/js/calc.js',
  './assets/js/chart.js',
  './assets/js/score.js',
  './assets/js/entries.js',
  './assets/js/ui.js',
  './assets/js/tabs/home.js',
  './assets/js/tabs/water.js',
  './assets/js/tabs/food.js',
  './assets/js/tabs/workout.js',
  './assets/js/tabs/data.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      // addAll is atomic — one 404 kills the whole install, so add individually
      .then(cache => Promise.all(PRECACHE.map(url => cache.add(url).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never touch the cloud sync API — it must always hit the network (or fail silently).
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req, { ignoreSearch: false }).then(hit => {
      if (hit) {
        // refresh in the background so the next launch is current
        fetch(req).then(res => {
          if (res && res.ok) caches.open(CACHE_VERSION).then(c => c.put(req, res.clone()));
        }).catch(() => {});
        return hit;
      }
      return fetch(req)
        .then(res => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then(c => c.put(req, copy));
          }
          return res;
        })
        .catch(() => {
          // navigations fall back to the app shell so deep links work offline
          if (req.mode === 'navigate') return caches.match('./index.html');
          return new Response('', { status: 504, statusText: 'offline' });
        });
    })
  );
});
