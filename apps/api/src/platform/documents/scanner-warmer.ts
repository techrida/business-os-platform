// Starts the virus scanner when an upload screen opens (X-C11): clamd runs on demand (infra/clamav/on-demand.sh), and
// a warm-up is one TCP connection to the clamav container's wake port, so its slow start happens while the person
// is still choosing a file.
import { wakeScanner } from './clamd.client';

/** Warm-ups closer together than this are dropped: one per process every 30 s is plenty for a 10-minute idle timer. */
export const WARM_MIN_INTERVAL_MS = 30_000;

export class ScannerWarmer {
  private last = -Infinity;

  /** `target` null: this deployment has no scanner (DOCUMENTS_SCAN_MODE=off); warm() does nothing. */
  constructor(
    private readonly target: { host: string; port: number } | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** Starts a warm-up in the background and returns at once. Never throws, never waits for the scanner. */
  warm(): void {
    if (this.target === null) return;
    const now = this.now();
    if (now - this.last < WARM_MIN_INTERVAL_MS) return;
    this.last = now;
    void wakeScanner(this.target.host, this.target.port);
  }
}
