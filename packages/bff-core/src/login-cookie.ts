import { z } from 'zod';

import { type Keyring, openSessionValue, sealSessionValue } from './session-crypto';

/** How long a started sign-in may take; also the login cookie's Max-Age. */
export const LOGIN_STATE_TTL_SECONDS = 600;
/** Sign-ins one browser may have in progress at once (one per tab, X-C34 auth-login#6); the oldest is dropped. */
export const MAX_PENDING_LOGINS = 3;
/** Largest JSON payload before sealing, in UTF-8 bytes, so the cookie stays under the 4096-byte browser limit. */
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

const LoginCookieSchema = z.object({
  v: z.literal(1),
  entries: z.array(PendingLoginSchema).max(MAX_PENDING_LOGINS),
});

/** The AAD of a login cookie: a staff-app cookie never opens in the portal, nor as a session record. */
export function loginCookieAad(app: 'workspace' | 'portal'): string {
  return app === 'workspace' ? 'ws:login' : 'pt:login';
}

export function sealLoginCookie(
  entries: readonly PendingLogin[],
  aad: string,
  ring: Keyring,
): string {
  return sealSessionValue(JSON.stringify({ v: 1, entries }), aad, ring);
}

/** The live entries of a login cookie, oldest first. Anything that does not open, parse or match is no entry. */
export function openLoginCookie(
  value: string | undefined,
  aad: string,
  ring: Keyring,
  now: number,
): PendingLogin[] {
  if (value === undefined || value === '') return [];
  const plain = openSessionValue(value, aad, ring);
  if (plain === null) return [];
  let json: unknown;
  try {
    json = JSON.parse(plain);
  } catch {
    return [];
  }
  const parsed = LoginCookieSchema.safeParse(json);
  if (!parsed.success) return [];
  return parsed.data.entries.filter((e) => e.exp > now);
}

/**
 * The entries with `entry` added last: an entry of the same state is replaced, and the oldest are dropped past
 * MAX_PENDING_LOGINS or MAX_LOGIN_PAYLOAD_BYTES. A lone entry too large to fit keeps its sign-in and returns to `/`.
 */
export function addPendingLogin(
  existing: readonly PendingLogin[],
  entry: PendingLogin,
): PendingLogin[] {
  let list = [...existing.filter((e) => e.state !== entry.state), entry];
  while (list.length > MAX_PENDING_LOGINS) list = list.slice(1);
  const size = () => Buffer.byteLength(JSON.stringify({ v: 1, entries: list }), 'utf8');
  while (size() > MAX_LOGIN_PAYLOAD_BYTES && list.length > 1) list = list.slice(1);
  if (size() > MAX_LOGIN_PAYLOAD_BYTES) return [{ ...entry, returnTo: '/' }];
  return list;
}
