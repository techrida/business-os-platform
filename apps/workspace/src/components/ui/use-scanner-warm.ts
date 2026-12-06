'use client';

// Upload controls start the virus scanner as they open (X-C11): clamd runs on demand and takes a while to start, so
// the warm-up lets it start while the person is still choosing a file.

/** The BFF route that starts the virus scanner. */
export const SCANNER_WARM_URL = '/api/documents/scanner/warm';

/** Starts the virus scanner when an upload control mounts; at most once a minute per tab. */
export function useScannerWarm(): void {
  throw new Error('not implemented');
}

/** Tests only: forget the last warm-up. */
export function __resetScannerWarmForTests(): void {
  throw new Error('not implemented');
}
