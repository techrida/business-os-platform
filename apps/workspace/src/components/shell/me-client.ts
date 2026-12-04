import { stepUpLoginUrl, STEP_UP_REQUIRED } from '@/lib/step-up';

/**
 * Browser calls to the `/api/me/**` route handlers for the profile dialog. Every answer comes back as a value, never
 * a throw, so each caller decides between an inline message and a toast.
 */

export type MeResult<T> =
  { ok: true; data: T } | { ok: false; status: number; code: string | null; message: string };

const OFFLINE = 'The server could not be reached. Check your connection and try again.';
const FAILED = 'That did not work. Try again.';

/** The search parameter that reopens the dialog on its security section after a fresh sign-in. */
export const PROFILE_PARAM = 'profile';
export const PROFILE_SECURITY = 'security';

async function refusal(res: Response): Promise<{ code: string | null; message: string }> {
  try {
    const body: unknown = await res.json();
    const error =
      body && typeof body === 'object' && 'error' in body
        ? (body.error as Record<string, unknown> | null)
        : null;
    const message =
      typeof error?.message === 'string' && error.message.trim() ? error.message : FAILED;
    return { code: typeof error?.code === 'string' ? error.code : null, message };
  } catch {
    return { code: null, message: FAILED };
  }
}

/** One call. `body` is sent as JSON; a 204 answers `undefined`. */
export async function meRequest<T = undefined>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<MeResult<T>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET',
      cache: 'no-store',
      ...(init.body !== undefined
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }
        : {}),
    });
  } catch {
    return { ok: false, status: 0, code: null, message: OFFLINE };
  }
  if (!res.ok) return { ok: false, status: res.status, ...(await refusal(res)) };
  if (res.status === 204) return { ok: true, data: undefined as T };
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: 502, code: null, message: FAILED };
  }
}

export const needsFreshSignIn = (result: MeResult<unknown>): boolean =>
  !result.ok && result.code === STEP_UP_REQUIRED;

/**
 * Sends the person through the fresh sign-in, coming back to this page with the dialog open on its security section.
 */
export function goToFreshSignIn(): void {
  const here = new URL(window.location.href);
  here.searchParams.set(PROFILE_PARAM, PROFILE_SECURITY);
  window.location.assign(stepUpLoginUrl(`${here.pathname}${here.search}`));
}
