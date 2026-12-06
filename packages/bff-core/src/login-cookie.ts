import { z } from 'zod';

import type { Keyring } from './session-crypto';

/** How long a started sign-in may take; also the login cookie's Max-Age. */
export const LOGIN_STATE_TTL_SECONDS = 600;
/** Sign-ins one browser may have in progress at once (one per tab, X-C34 auth-login#6); the oldest is dropped. */
export const MAX_PENDING_LOGINS = 3;
/** Largest JSON payload before sealing, so the cookie stays under the 4096-byte browser limit. */
export const MAX_LOGIN_PAYLOAD_BYTES = 2800;

export const PendingLoginSchema = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  /**
   * This sign-in's own binding (R-90): 32 random bytes, base64url. It survives resealing when another tab adds an
   * entry, so a twin holding a newer cookie still matches the outcome its winner recorded.
   */
  b: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  codeVerifier: z.string().min(43),
  nonce: z.string().min(1),
  returnTo: z.string(),
  /** Set for `freshSignIn` logins: epoch seconds when the login began. */
  reauthAfter: z.number().int().optional(),
  /** Dev builds only (X-C06, kept by R-21): a dev persona switch, whose ZITADEL session has no auth_time. */
  devAccountSwitch: z.literal(true).optional(),
  /** Epoch seconds after which this entry is ignored. */
  exp: z.number().int(),
});
export type PendingLogin = z.infer<typeof PendingLoginSchema>;

/** The AAD of a login cookie: a staff-app cookie never opens in the portal, nor as a session record. */
export function loginCookieAad(_app: 'workspace' | 'portal'): string {
  throw new Error('not implemented');
}

export function sealLoginCookie(_entries: readonly PendingLogin[], _aad: string, _ring: Keyring): string {
  throw new Error('not implemented');
}

export function openLoginCookie(_value: string | undefined, _aad: string, _ring: Keyring, _now: number): PendingLogin[] {
  throw new Error('not implemented');
}

export function addPendingLogin(_existing: readonly PendingLogin[], _entry: PendingLogin): PendingLogin[] {
  throw new Error('not implemented');
}
