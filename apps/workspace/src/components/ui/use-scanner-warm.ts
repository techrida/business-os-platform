'use client';

// Upload controls start the virus scanner as they open (X-C11): clamd runs on demand and takes a while to start, so
// the warm-up lets it start while the person is still choosing a file.
import { useEffect } from 'react';

/** The BFF route that starts the virus scanner. */
export const SCANNER_WARM_URL = '/api/documents/scanner/warm';

const WARM_EVERY_MS = 60_000;
let lastWarm = -Infinity;

/** Starts the virus scanner when an upload control mounts; at most once a minute per tab. */
export function useScannerWarm(): void {
  useEffect(() => {
    const now = Date.now();
    if (now - lastWarm < WARM_EVERY_MS) return;
    lastWarm = now;
    // Best effort: neither a failed request nor a throwing fetch may break the upload control.
    try {
      void Promise.resolve(fetch(SCANNER_WARM_URL, { method: 'POST', cache: 'no-store' })).catch(
        () => undefined,
      );
    } catch {
      // ignored
    }
  }, []);
}

/** Tests only: forget the last warm-up. */
export function __resetScannerWarmForTests(): void {
  lastWarm = -Infinity;
}
