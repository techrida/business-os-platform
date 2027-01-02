import 'server-only';

import { TelemetryPreferenceSchema } from '@bos/contracts';

import { apiFetch } from './api';
import type { Session } from './session';

export type TelemetryPreferenceRead =
  | { ok: true; optIn: boolean }
  | { ok: false; message: string };

/**
 * Reads the caller's own telemetry preference. A failed or malformed read is an honest error,
 * never a fabricated default: the page must not show a toggle that claims an unknown state.
 */
export async function getTelemetryPreference(
  session: Session,
): Promise<TelemetryPreferenceRead> {
  let res: Response;
  try {
    res = await apiFetch(session, '/v1/me/telemetry', { cache: 'no-store' });
  } catch {
    return { ok: false, message: 'The platform did not answer. Try again in a moment.' };
  }
  if (!res.ok) {
    if (res.status === 401) {
      return { ok: false, message: 'Your session has expired. Sign in again to continue.' };
    }
    if (res.status === 403) {
      return { ok: false, message: "You don't have permission to view this preference." };
    }
    if (res.status === 503) {
      return { ok: false, message: 'This is not available right now. Try again in a moment.' };
    }
    return { ok: false, message: 'The platform did not answer as expected. Try again in a moment.' };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, message: 'The platform did not answer as expected. Try again in a moment.' };
  }
  const parsed = TelemetryPreferenceSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, message: 'The platform did not answer as expected. Try again in a moment.' };
  }
  return { ok: true, optIn: parsed.data.optIn };
}
