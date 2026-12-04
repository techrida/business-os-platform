'use client';

import { useEffect } from 'react';

/** How often a visible portal tab asks whether it is still signed in. */
export const SESSION_WATCH_INTERVAL_MS = 30_000;
const CHECK_TIMEOUT_MS = 10_000;

/** The sign-in page, coming back to `location` afterwards (the server checks the path again). */
export function signInHref(location: Pick<Location, 'pathname' | 'search'>): string {
  return `/auth/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
}

export interface CheckDeps {
  fetchSession: () => Promise<Response>;
  navigate: (href: string) => void;
  location: Pick<Location, 'pathname' | 'search'>;
}

/** One check: a 401 sends the tab to sign-in. Anything else (signed in, store down, offline) leaves it. */
export async function checkSession(
  deps: CheckDeps,
): Promise<'signed-in' | 'signed-out' | 'unknown'> {
  let status: number;
  try {
    status = (await deps.fetchSession()).status;
  } catch {
    return 'unknown';
  }
  if (status === 401) {
    deps.navigate(signInHref(deps.location));
    return 'signed-out';
  }
  return status === 204 ? 'signed-in' : 'unknown';
}

/**
 * Sends an idle portal tab to sign-in once its session is gone (an admin signed the person out, or it ended), so its
 * pages do not stay up and clickable (PROD-U40). The portal has no other background request. It checks every 30 s
 * while the tab is visible, and at once when the tab is shown or focused again.
 */
export function SessionWatch(): null {
  useEffect(() => {
    let done = false;
    let inFlight = false;
    const check = async () => {
      if (done || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const outcome = await checkSession({
          fetchSession: () =>
            fetch('/api/session', {
              cache: 'no-store',
              signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
            }),
          navigate: (href) => window.location.assign(href),
          location: window.location,
        });
        if (outcome === 'signed-out') done = true;
      } finally {
        inFlight = false;
      }
    };
    const onShown = () => void check();
    const timer = window.setInterval(onShown, SESSION_WATCH_INTERVAL_MS);
    document.addEventListener('visibilitychange', onShown);
    window.addEventListener('focus', onShown);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onShown);
      window.removeEventListener('focus', onShown);
    };
  }, []);
  return null;
}
