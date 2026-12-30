/**
 * CipherLedger AI 3.0 — Privacy-Hardened PWA Service Worker
 *
 * SECURITY INVARIANT:
 * - NEVER caches or intercepts private financial API requests (`/api/*`),
 *   receipts, KYC documents, exports, auth endpoints, or any response marked
 *   `Cache-Control: no-store` / `private`.
 * - Caches ONLY public static interface shell assets (`/assets/*`, `/icons/*`, `/manifest.webmanifest`).
 * - Uses controlled update activation (`SKIP_WAITING` on explicit user confirmation)
 *   so active financial forms are never interrupted unexpectedly.
 */

const SHELL_CACHE = 'cipherledger-shell-v3-p21';
const PRECACHE_URLS = [
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

const FORBIDDEN_PATH_PREFIXES = [
  '/api/',
  '/api',
  '/register',
  '/login',
  '/logout',
  '/me',
  '/health',
  '/ready',
  '/live',
  '/exchange-rates',
];

const ALLOWED_STATIC_PREFIXES = ['/assets/', '/icons/'];
const ALLOWED_STATIC_EXACT = new Set(['/manifest.webmanifest', '/favicon.ico']);

function isStrictlyPublicStaticUrl(urlObj) {
  if (!urlObj || urlObj.origin !== self.location.origin) return false;
  const p = urlObj.pathname;
  if (p === '/sw.js') return false;

  for (const forbidden of FORBIDDEN_PATH_PREFIXES) {
    if (p === forbidden || p.startsWith(forbidden + '/')) {
      return false;
    }
  }
  if (p.startsWith('/api')) return false;
  if (ALLOWED_STATIC_EXACT.has(p)) return true;
  return ALLOWED_STATIC_PREFIXES.some((prefix) => p.startsWith(prefix));
}

function isResponseCacheable(response) {
  if (!response || !response.ok || response.type !== 'basic') return false;
  const cc = (response.headers.get('cache-control') || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private')) return false;
  if (response.headers.get('set-cookie')) return false;
  return true;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => {
        // Non-fatal if optional icon precache fails during offline dev
      })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== SHELL_CACHE).map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event && event.data ? event.data : {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let urlObj;
  try {
    urlObj = new URL(req.url);
  } catch {
    return;
  }

  // Strictly bypass ALL API routes, auth routes, documents, and cross-origin requests
  if (urlObj.origin !== self.location.origin) return;
  if (urlObj.pathname === '/api' || urlObj.pathname.startsWith('/api/')) return;
  if (req.headers && req.headers.get('authorization')) return;

  // Navigation requests: always network-first, NEVER cache HTML containing runtime session state;
  // only return a clean offline notice page when the network is unreachable.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(
        () =>
          new Response(
            '<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>CipherLedger AI — Offline</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#090d12;color:#f4f7fa;font-family:system-ui,-apple-system,sans-serif;padding:24px}main{max-width:420px;background:#141e26;border:1px solid rgba(148,163,184,.24);border-radius:14px;padding:24px}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;line-height:1.5;color:#a8b7c7;margin:0 0 16px}button{background:#38d9a9;color:#041c15;border:0;border-radius:10px;padding:10px 16px;font-weight:600;cursor:pointer}</style></head><body><main><h1>You are currently offline</h1><p>CipherLedger AI does not cache private financial records or balances in offline browser storage. Reconnect to access your live encrypted ledger.</p><button onclick="location.reload()">Retry Connection</button></main></body></html>',
            {
              status: 503,
              headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
              },
            }
          )
      )
    );
    return;
  }

  // Only cache explicitly allowlisted public static shell files (/assets/*, /icons/*, /manifest.webmanifest)
  if (!isStrictlyPublicStaticUrl(urlObj)) {
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((networkRes) => {
          if (isResponseCacheable(networkRes)) {
            const copy = networkRes.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return networkRes;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
