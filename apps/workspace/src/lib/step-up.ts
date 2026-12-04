/**
 * The fresh sign-in a step needing a recent sign-in sends the person through (K7). Plain data with no
 * `server-only`, so the profile dialog in the browser builds the same URL the server actions redirect to.
 */

/** The API's code for "this decision needs a recent sign-in". */
export const STEP_UP_REQUIRED = 'step_up_required';

/**
 * The normal login route with `prompt=login` and `max_age=0`, so ZITADEL asks for the credentials
 * again even with a live ZITADEL session. `max_age` also obliges the IdP (OIDC Core 3.1.2.1) to
 * report `auth_time`, which the API needs fresh. Going through /auth/login keeps
 * every login protection: the `__Host-` binding cookie, server-side state and `safeReturnTo`. The
 * callback then creates a new session holding the new tokens.
 */
export function stepUpLoginUrl(returnTo: string): string {
  return `/auth/login?prompt=login&max_age=0&returnTo=${encodeURIComponent(returnTo)}`;
}
