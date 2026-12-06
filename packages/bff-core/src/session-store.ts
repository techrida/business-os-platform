import { createHash, randomBytes } from 'node:crypto';

import { sessionIndexKey, sessionRevokeKey, signOutMarkKey } from '@bos/contracts';
import { Redis } from 'ioredis';
import { z } from 'zod';

import { type Keyring, openSessionValue, sealSessionValue } from './session-crypto';
import { onClientError, VALKEY_CLIENT_OPTIONS } from './valkey-client';
import {
  clientStatus,
  CONNECT_WAIT_MS,
  errorCategory,
  whenReady,
  withDeadline,
} from './valkey-health';

/**
 * Server-side sessions for the workspace and portal BFFs (`createSessionStore`, one store per app).
 *
 * The browser only ever holds an opaque 256-bit id in a `__Host-` cookie. Tokens live in
 * Valkey at `<ws|pt>:sess:<SHA-256 of the id, hex>` and never reach the browser. The key is hashed so
 * that anyone who can list keys (KEYS, SCAN, an AOF or RDB file) learns no usable cookie value,
 * and each value is an AES-256-GCM envelope bound to its key (see session-crypto.ts). The ID
 * token is kept in the record for its readers only (`peekSession`: logout sends it as `id_token_hint`,
 * without which ZITADEL does not end its own session, and the portal's step-up routes forward it). It
 * never leaves the store through `getSession`, and is never logged. All timestamps are epoch seconds,
 * the same unit as a JWT `exp`.
 *
 * The portal store holds only customer and vendor users whose IdP org maps to a party (ADR 0027): a
 * stored record that says otherwise (staff, any other kind, no party) is no session.
 */

export type OrgKind = 'staff' | 'customer' | 'vendor';
export type BffApp = 'workspace' | 'portal';

/** The env keys the store and the sign-in client read. Each app passes its own validated env. */
export interface BffEnv {
  VALKEY_URL: string;
  OIDC_STATE_VALKEY_URL: string;
  SESSION_ENC_KEY: string;
  SESSION_ENC_KEY_ID: string;
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  OIDC_CLIENT_SECRET: string;
  OIDC_REDIRECT_URI: string;
  OIDC_AUDIENCE: string;
}

export interface OidcTokens {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  /** Access token expiry, epoch seconds. */
  accessExp: number;
}

export interface Session {
  id: string;
  sub: string;
  orgId: string;
  orgKind: OrgKind;
  /** Portal only: the customer or vendor party behind the user's IdP org (ADR 0027). */
  partyId?: string;
  roles: string[];
  accessToken: string;
  refreshToken?: string;
  accessExp: number;
  createdAt: number;
  lastSeenAt: number;
}

export interface SessionLimits {
  idle: number;
  absolute: number;
}

/** The part of Next's request cookie store the session store uses. */
export interface BffCookieJar {
  get(name: string): { value: string } | undefined;
  set(
    name: string,
    value: string,
    options: { httpOnly: boolean; secure: boolean; sameSite: 'lax'; path: string; maxAge: number },
  ): void;
}

export interface SessionStoreConfig {
  /** Next's `cookies` from `next/headers` (the facade passes it). */
  cookies: () => Promise<BffCookieJar>;
  /** React's `cache` from `react` (the facade passes it): one session read per render. */
  cache: <F extends (...args: never[]) => unknown>(fn: F) => F;
  /** Which app this is: the key prefix (`ws` or `pt`), and SESSION_APP of X-C34. */
  app: BffApp;
  /** The session cookie name (the app's `cookieName('session')` or `portalCookieName('session')`). */
  sessionCookie: string;
  /** The org kinds a stored record may hold; anything else is no session. */
  orgKinds: readonly [OrgKind, ...OrgKind[]];
  /** True for the portal: a record without a party id is no session, and the party id is stored. */
  partyRequired: boolean;
  /** The idle and absolute limits for a session with these roles. */
  limits: (roles: readonly string[]) => SessionLimits;
  env: () => BffEnv;
  refreshTokens: (refreshToken: string) => Promise<OidcTokens>;
  /** The app's SessionUnavailableError class (it stays in the app: client components import it). */
  unavailableError: new () => Error;
}

/**
 * What is stored in Valkey: the session minus its id (the id is the key), plus the ID token,
 * which only `peekSession` hands out. `Session` leaves it out on purpose, so no
 * Server Component holds it one prop away from the browser.
 */
type StoredSession = Omit<Session, 'id'> & {
  idToken?: string;
  /**
   * The person's sign-out mark when this session started (`signOutMarkKey`), absent when they had none. The session
   * ends as soon as the current mark differs.
   */
  signOutMark?: string;
  /** Which app wrote it (C08 session list). Absent on records stored before X-C34. */
  app?: BffApp;
  /** The client address at sign-in (`clientIp`), null when unknown. Absent on records stored before X-C34. */
  ip?: string | null;
  /** The browser's User-Agent at sign-in, at most MAX_USER_AGENT_LENGTH characters, null when absent. */
  userAgent?: string | null;
};

export type NewSessionData = Omit<
  StoredSession,
  'createdAt' | 'lastSeenAt' | 'signOutMark' | 'app' | 'ip' | 'userAgent'
>;

/** `getSession` options. */
export interface GetSessionOptions {
  /**
   * Whether this read counts as activity and moves the idle timer (default true). Background
   * polls (badge counts, notifications, telemetry) pass false: they still refresh tokens, but a
   * tab left open must not keep the session alive.
   */
  slide?: boolean;
}

export interface SessionStore<S extends Session> {
  readonly SESSION_COOKIE: string;
  getRedis(): Redis;
  __setRedisForTests(client: Redis | undefined): void;
  createSession(
    data: NewSessionData,
    seen?: { ip?: string | null; userAgent?: string | null },
  ): Promise<string>;
  setSessionCookie(id: string): Promise<void>;
  clearSessionCookie(): Promise<void>;
  destroySession(id: string): Promise<void>;
  peekSession(id: string): Promise<{ idToken?: string } | null>;
  getSession(options?: GetSessionOptions): Promise<S | null>;
  sessionStatus(): Promise<'signed-in' | 'signed-out'>;
}

/** Sliding idle timeout: a session unused for this long is gone. */
export const IDLE_SECONDS = 3600;
/** Hard cap from sign-in, however active the user is. */
export const ABSOLUTE_SECONDS = 86400;
/** Roles whose sessions get the shorter limits below (blueprint: "AAL3 for privileged roles (15 min idle, 12 h absolute)"). */
export const PRIVILEGED_ROLES: readonly string[] = ['founder'];
/** Idle timeout for a session holding a privileged role. */
export const PRIVILEGED_IDLE_SECONDS = 900;
/** Hard cap from sign-in for a session holding a privileged role. */
export const PRIVILEGED_ABSOLUTE_SECONDS = 43200;

/** The staff app's limits (X-C34 9b): the idle and absolute limits of a session with these roles. */
export function limitsFor(roles: readonly string[]): SessionLimits {
  return roles.some((role) => PRIVILEGED_ROLES.includes(role))
    ? { idle: PRIVILEGED_IDLE_SECONDS, absolute: PRIVILEGED_ABSOLUTE_SECONDS }
    : { idle: IDLE_SECONDS, absolute: ABSOLUTE_SECONDS };
}

/** The portal's limits: one pair for everyone. */
export function standardLimits(_roles: readonly string[]): SessionLimits {
  return { idle: IDLE_SECONDS, absolute: ABSOLUTE_SECONDS };
}

/**
 * A sliding write is skipped when the record was last written less than this many seconds ago, so
 * a busy page does not write the same record on every request. The idle limit is measured from the
 * last write, so it can end up to this many seconds early.
 */
const SLIDE_MIN_INTERVAL_SECONDS = 60;

/** Refresh the access token when fewer than this many seconds remain, so API calls never race its expiry. */
const REFRESH_MARGIN_SECONDS = 60;
/** Upper bound on one refresh round-trip; the lock expires by itself if a process dies mid-refresh. */
const REFRESH_LOCK_MS = 10_000;
/** The longest a browser may report as its user agent; the rest is cut. */
const MAX_USER_AGENT_LENGTH = 500;
/** How often a refreshed record is written again when concurrent requests keep changing it. */
const REFRESH_WRITE_ATTEMPTS = 3;

/** 32 random bytes in base64url is exactly 43 characters with no padding. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Valkey key names. Callers pass the raw id (after the SESSION_ID_PATTERN check); only these
 * functions hash it, so the raw id never appears in a key (CR-13).
 */
const hashId = (id: string) => createHash('sha256').update(id).digest('hex');

/** Reads `Date.now()` so tests control time with `vi.setSystemTime`. */
function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Compare-and-set: write the new value only if the key still holds exactly what we read.
 * This stops a slow request from writing back stale tokens over a fresh refresh, and from
 * resurrecting a session that a concurrent logout just deleted (GET then returns false).
 */
const CAS_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
end
return false
`;

/** Delete the lock only if we still own it, so a slow holder never frees someone else's lock. */
const UNLOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** Total time one request may spend reading its session record, including the one retry. */
const READ_DEADLINE_MS = 2000;

/** How long the sign-out mark read may take, readiness wait included. */
const MARK_READ_DEADLINE_MS = 1000;

/** Where a store failure happened. `cleanup` is the best-effort delete of an invalid record. */
type StoreStage = 'read' | 'sign_out_mark' | 'slide' | 'rotate' | 'cleanup';
/** What the failure meant for this request. */
type StoreOutcome = 'unavailable' | 'kept' | 'signed_out';

/** One app's session store. The facade in each app passes its cookie name, env and Next's request APIs. */
export function createSessionStore<S extends Session = Session>(
  _config: SessionStoreConfig,
): SessionStore<S> {
  throw new Error('not implemented');
}
