// Business OS service worker (X-M01). Hand-written on purpose: it stores only the offline page and the
// style and script files that page needs, never a page someone opened and never an API answer.
// It answers only same-origin GET navigations (network first, offline page on failure) and same-origin
// GET requests for /_next/static/ files it already holds. Everything else goes to the network untouched.

const SHELL_CACHE = 'bos-shell-v1';
const SHELL_CACHE_PREFIX = 'bos-shell-';
const OFFLINE_URL = '/offline';
const STATIC_PREFIX = '/_next/static/';
// Every /_next/static/ script or style file the offline page names, in its tags or in its inline data.
const STATIC_ASSET = /\/_next\/static\/[A-Za-z0-9_\-./~%]+?\.(?:js|css)/g;

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const response = await fetch(OFFLINE_URL, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error('offline page not available');
  const html = await response.clone().text();
  const assets = [...new Set(html.match(STATIC_ASSET) ?? [])];
  await cache.put(OFFLINE_URL, response);
  await cache.addAll(assets);
}

async function dropOldShells() {
  const names = await caches.keys();
  for (const name of names) {
    // A cache with another prefix is not ours and is left alone.
    if (name.startsWith(SHELL_CACHE_PREFIX) && name !== SHELL_CACHE) await caches.delete(name);
  }
}

async function offlineResponse() {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(OFFLINE_URL);
  return hit ?? Response.error();
}

async function cachedOrNetwork(request) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(request);
  // Never cache.put here: nothing is stored after install.
  return hit ?? fetch(request);
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(dropOldShells().then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  // Sign-out posts, form posts and server actions go straight to the network.
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    // A page answered by the server (any status, redirects included) is passed through unchanged and not
    // stored; only a network failure shows the offline page.
    event.respondWith(fetch(request).catch(() => offlineResponse()));
    return;
  }
  if (url.pathname.startsWith(STATIC_PREFIX)) {
    event.respondWith(cachedOrNetwork(request));
    return;
  }
  // Everything else (API calls, data requests of client navigation, icons, the manifest) is not ours.
});
