import { Injectable } from '@nestjs/common';

/** The window of the `errors.rate` rule (`names/platform/keys.md:244`). */
export const ERROR_RATE_WINDOW_MS = 300_000;
/** More than this many server errors inside the window is a burst. */
export const ERROR_RATE_THRESHOLD = 5;
/** After a burst was handed out, the next one is handed out no sooner than this. */
export const ERROR_BURST_COOLDOWN_MS = 300_000;
/** At most this many error times are kept; the count in a burst never goes above it. */
export const ERROR_WINDOW_MAX = 1_000;

export interface ServerErrorBurst {
  /** Server errors inside the last ERROR_RATE_WINDOW_MS, this one included. */
  count: number;
  /** Route template of the error that made the burst, for example `/v1/invoices/:id`. */
  route: string;
  /** Correlation id of that request; null when the request had none. */
  correlationId: string | null;
  /** When that error was recorded (milliseconds since 1970). */
  atMs: number;
}

export type ServerErrorListener = (burst: ServerErrorBurst) => void;

/**
 * Counts server errors of this process in a sliding window and hands out one burst per cooldown. It knows
 * nothing about alerts: the API's ServerErrorAlerter listens. Provided by ObsModule in both processes; only
 * the API's HTTP middleware records into it.
 */
@Injectable()
export class ServerErrorWatch {
  private readonly times: number[] = [];
  private readonly listeners: ServerErrorListener[] = [];
  private lastBurstAtMs: number | null = null;

  record(route: string, correlationId: string | null, nowMs = Date.now()): void {
    this.times.push(nowMs);
    while (this.times.length > 0 && this.times[0] <= nowMs - ERROR_RATE_WINDOW_MS) {
      this.times.shift();
    }
    while (this.times.length > ERROR_WINDOW_MAX) this.times.shift();
    if (this.times.length <= ERROR_RATE_THRESHOLD) return;
    if (
      this.lastBurstAtMs !== null &&
      nowMs - this.lastBurstAtMs < ERROR_BURST_COOLDOWN_MS
    ) {
      return;
    }
    this.lastBurstAtMs = nowMs;
    const burst: ServerErrorBurst = { count: this.times.length, route, correlationId, atMs: nowMs };
    for (const listener of this.listeners) {
      try {
        listener(burst);
      } catch {
        // A listener's failure must not reach the response path.
      }
    }
  }

  onBurst(listener: ServerErrorListener): void {
    this.listeners.push(listener);
  }

  /** Lets the next error hand out a burst again after `delayMs`, as if the last burst was never sent. */
  retryAfter(delayMs: number, nowMs = Date.now()): void {
    this.lastBurstAtMs = nowMs - ERROR_BURST_COOLDOWN_MS + delayMs;
  }
}
