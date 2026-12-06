/** The service worker file (`public/sw.js`), registered for the whole site. */
export const SERVICE_WORKER_PATH = '/sw.js';
/** The page the service worker shows when a page cannot be fetched (`app/offline/page.tsx`). */
export const OFFLINE_PATH = '/offline';
/** The icon sizes `app/icons/[size]/route.tsx` draws and the manifest lists. */
export const PWA_ICON_SIZES = [192, 512] as const;
export type PwaIconSize = (typeof PWA_ICON_SIZES)[number];
/** Cobalt, the primary colour (`DESIGN.md:5`, `primary: '#2563eb'`). */
export const PWA_THEME_COLOR = '#2563eb';
export const PWA_BACKGROUND_COLOR = '#ffffff';
export const PWA_NAME = 'Customer portal - Business OS';
export const PWA_SHORT_NAME = 'Business OS';
export const PWA_DESCRIPTION = 'Business OS customer and vendor portal';
/** The install button, the same in both apps (`names/platform/ui.md:447`). */
export const INSTALL_LABEL = 'Install Business OS';
/** Our own install button shows from this width; below it Chrome shows its own prompt. Same edge as the header. */
export const INSTALL_MEDIA_QUERY = '(min-width: 768px)';

/** Registers the service worker in a compiled build, when the browser has one and no test robot drives it. Never throws. */
export function registerServiceWorker(): void {
  if (process.env.NODE_ENV !== 'production') return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  // Browser tests run without a worker so page.route and timings stay as they were; apps/workspace/e2e/p7/platform/pwa.spec.ts registers it itself.
  if (navigator.webdriver === true) return;
  // No worker means no offline page; the app works the same.
  navigator.serviceWorker.register(SERVICE_WORKER_PATH, { scope: '/' }).catch(() => {});
}
