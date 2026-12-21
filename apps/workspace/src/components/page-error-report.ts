import type { PageErrorReport } from '@bos/contracts';
import { PAGE_ERROR_DIGEST_PATTERN } from '@bos/contracts/constants';

/** Where the error page sends its report (the workspace route of `app/telemetry/errors`). */
export const PAGE_ERROR_ENDPOINT = '/telemetry/errors';

/** A Next.js digest the API accepts, or null. */
export function digestOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('digest' in error)) return null;
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === 'string' && PAGE_ERROR_DIGEST_PATTERN.test(digest) ? digest : null;
}

/** Sends one report. Best effort: never throws, never shows anything. */
export function reportPageError(report: PageErrorReport): void {
  try {
    const body = JSON.stringify(report);
    // sendBeacon survives the page being closed, which is when an error boundary may unmount.
    // It returns false when the browser refuses to queue the request.
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.sendBeacon === 'function' &&
      navigator.sendBeacon(PAGE_ERROR_ENDPOINT, new Blob([body], { type: 'application/json' }))
    ) {
      return;
    }
    void fetch(PAGE_ERROR_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {
      // Telemetry is best effort: never surface a failure to the user.
    });
  } catch {
    // Browser APIs may refuse telemetry synchronously; it must not replace the error page.
  }
}
