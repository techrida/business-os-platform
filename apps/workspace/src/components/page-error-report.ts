import type { PageErrorReport } from '@bos/contracts';

/** Where the error page sends its report (the workspace route of `app/telemetry/errors`). */
export const PAGE_ERROR_ENDPOINT = '/telemetry/errors';

/** A Next.js digest the API accepts, or null. */
export function digestOf(_error: unknown): string | null {
  throw new Error('not implemented');
}

/** Sends one report. Best effort: never throws, never shows anything. */
export function reportPageError(_report: PageErrorReport): void {
  throw new Error('not implemented');
}
