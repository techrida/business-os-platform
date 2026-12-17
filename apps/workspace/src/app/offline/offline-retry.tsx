'use client';

import { useEffect, type ReactElement } from 'react';

import { Button } from '@/components/ui/button';

const RETRY_STORAGE_KEY = 'bos-offline-retry';
const RETRY_DELAYS_MS = [1000, 2000, 4000] as const;

function nextRetryDelay(pathname: string): number | null {
  try {
    const raw = window.sessionStorage.getItem(RETRY_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as { path?: unknown; count?: unknown }) : null;
    const count =
      parsed && parsed.path === pathname && typeof parsed.count === 'number' ? parsed.count : 0;
    const delay = RETRY_DELAYS_MS[count];
    if (delay === undefined) return null;
    window.sessionStorage.setItem(
      RETRY_STORAGE_KEY,
      JSON.stringify({ path: pathname, count: count + 1 }),
    );
    return delay;
  } catch {
    return RETRY_DELAYS_MS[0];
  }
}

function clearRetryCount(): void {
  try {
    window.sessionStorage.removeItem(RETRY_STORAGE_KEY);
  } catch {
    /* Storage may be unavailable in restricted contexts. */
  }
}

/**
 * Reloads the page the person asked for (the address bar still shows it) now, when the connection
 * returns, or after a brief backoff if the browser already reports online (e.g., when a service
 * worker returned the cached offline page during a reconnect race).
 */
export function OfflineRetry({
  reload = () => window.location.reload(),
}: {
  reload?: () => void;
}): ReactElement {
  useEffect(() => {
    const onOnline = () => {
      clearRetryCount();
      reload();
    };
    window.addEventListener('online', onOnline);
    let timer: number | undefined;
    if (window.location.pathname !== '/offline' && navigator.onLine) {
      const delay = nextRetryDelay(window.location.pathname);
      if (delay !== null) {
        timer = window.setTimeout(reload, delay);
      }
    }
    return () => {
      window.removeEventListener('online', onOnline);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [reload]);
  return (
    <Button
      type="button"
      onClick={() => {
        clearRetryCount();
        reload();
      }}
    >
      Retry
    </Button>
  );
}
