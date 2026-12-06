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
