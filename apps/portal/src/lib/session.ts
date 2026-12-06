import 'server-only';

import { createHash, randomBytes } from 'node:crypto';

import { sessionIndexKey, sessionRevokeKey, signOutMarkKey } from '@bos/contracts';
import { Redis, type RedisOptions } from 'ioredis';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { z } from 'zod';

import { portalCookieName } from './cookie-name';
import { getEnv } from './env';
import { refreshTokens } from './oidc';
import { type Keyring, openSessionValue, sealSessionValue } from './session-crypto';
import { SessionUnavailableError } from './session-unavailable';
import {
  clientStatus,
  CONNECT_WAIT_MS,
  errorCategory,
  whenReady,
  withDeadline,
} from './valkey-health';

/**
 * Server-side sessions for the portal BFF. Copied from apps/workspace/src/lib/session.ts (dedupe
 * later). Differences: the `pt:` key prefix and cookie name, and a session exists only for a
 * customer or vendor user whose IdP org maps to a party (ADR 0027), so `orgKind` is `customer` or
 * `vendor` and `partyId` is always set. A stored record that says otherwise (staff, any other
 * kind, no party) is no session. The layouts send each kind to its own screens.
 *
 * The browser only ever holds an opaque 256-bit id in a `__Host-` cookie. Tokens live in
 * Valkey at `pt:sess:<SHA-256 of the id, hex>` and never reach the browser. The key is hashed so
 * that anyone who can list keys (KEYS, SCAN, an AOF or RDB file) learns no usable cookie value,
 * and each value is an AES-256-GCM envelope bound to its key (see session-crypto.ts). The ID
 * token is kept in the record for one reader only: logout sends it as `id_token_hint`, without
 * which ZITADEL does not end its own session. It never leaves this module through `getSession`,
 * and is never logged. All timestamps are epoch seconds, the same unit as a JWT `exp`.
 */

/** `__Host-` makes the browser insist on Secure, Path=/ and no Domain, so no subdomain can plant or read it. */
export const SESSION_COOKIE = portalCookieName('session');
/** Sliding idle timeout: a session unused for this long is gone. */
export const IDLE_SECONDS = 3600;
/** Hard cap from sign-in, however active the user is. */
export const ABSOLUTE_SECONDS = 86400;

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
/** Which app wrote a session record; also the prefix of its member in the person's index set. */
const SESSION_APP = 'portal';
/** The longest a browser may report as its user agent; the rest is cut. */
const MAX_USER_AGENT_LENGTH = 500;
/** How often a refreshed record is written again when concurrent requests keep changing it. */
const REFRESH_WRITE_ATTEMPTS = 3;

export interface Session {
  id: string;
  sub: string;
  orgId: string;
  orgKind: 'customer' | 'vendor';
  /** The customer or vendor party behind the user's IdP org (ADR 0027). */
  partyId: string;
  roles: string[];
  accessToken: string;
  refreshToken?: string;
  accessExp: number;
  createdAt: number;
  lastSeenAt: number;
}

/**
 * What is stored in Valkey: the session minus its id (the id is the key), plus the ID token,
 * which only `peekSession` hands out. It has two readers: logout (`id_token_hint`) and the
 * `/api/me/security/**` route handlers, which forward it as `x-bos-id-token` on the steps that need
 * a recent sign-in (the API reads `auth_time` from it). `Session` leaves it out on purpose, so no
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
  app?: 'workspace' | 'portal';
  /** The client address at sign-in (`clientIp`), null when unknown. Absent on records stored before X-C34. */
  ip?: string | null;
  /** The browser's User-Agent at sign-in, at most MAX_USER_AGENT_LENGTH characters, null when absent. */
  userAgent?: string | null;
};

const StoredSessionSchema = z.object({
  sub: z.string().min(1),
  orgId: z.string().min(1),
  orgKind: z.enum(['customer', 'vendor']),
  partyId: z.guid(),
  roles: z.array(z.string()),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  idToken: z.string().min(1).optional(),
  accessExp: z.number().int(),
  createdAt: z.number().int(),
  lastSeenAt: z.number().int(),
  signOutMark: z.string().min(1).optional(),
  app: z.enum(['workspace', 'portal']).optional(),
  ip: z.string().max(64).nullable().optional(),
  userAgent: z.string().max(500).nullable().optional(),
});

/** 32 random bytes in base64url is exactly 43 characters with no padding. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Valkey key names. Callers pass the raw id (after the SESSION_ID_PATTERN check); only these
 * functions hash it, so the raw id never appears in a key (CR-13).
 */
const hashId = (id: string) => createHash('sha256').update(id).digest('hex');
const sessionKey = (id: string) => `pt:sess:${hashId(id)}`;
const refreshLockKey = (id: string) => `${sessionKey(id)}:refresh`;

/** Reads `Date.now()` so tests control time with `vi.setSystemTime`. */
function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

// ---------------------------------------------------------------------------------------------
// Redis
// ---------------------------------------------------------------------------------------------

/**
 * Fail fast in a Valkey outage (CR-03): a command gets one second and one retry, and with the
 * offline queue off nothing piles up waiting for a connection, so a request fails in about a
 * second instead of hanging. Shared with the OIDC state client.
 */
export const VALKEY_CLIENT_OPTIONS = {
  commandTimeout: 1000,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
} as const satisfies RedisOptions;

// `whenReady` lives in valkey-health.ts (the login rate limiter needs it without `server-only`);
// it is re-exported here for the OIDC state client, which has always imported it from this module.
export { whenReady };

let redis: Redis | undefined;

/** One shared connection per process, created on first use (so `next build` needs no Valkey). */
export function getRedis(): Redis {
  if (!redis) {
    redis = new Redis(getEnv().VALKEY_URL, { ...VALKEY_CLIENT_OPTIONS });
    onClientError(redis, 'session');
  }
  return redis;
}

/**
 * ioredis emits `error` for every failed connect and reconnect. With no listener it prints the whole
 * error to the console, and the message of an ioredis error can carry the host, the key and the stored
 * record. This listener logs the error name only, so the line is safe and carries the one thing an
 * operator needs: that the client is failing. Shared with the OIDC state client.
 */
export function onClientError(client: Redis, which: 'session' | 'oidc'): void {
  client.on('error', (err: unknown) => {
    console.warn(
      JSON.stringify({
        event: 'valkey.client_error',
        client: which,
        error: err instanceof Error ? err.name : 'unknown',
        category: errorCategory(err),
      }),
    );
  });
}

/** `getRedis()` once it can take commands; see `whenReady`. */
function readyRedis(): Promise<Redis> {
  return whenReady(getRedis());
}

/** Tests only: inject an ioredis-mock instance, or pass undefined to drop the injected one. */
export function __setRedisForTests(client: Redis | undefined): void {
  redis = client;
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

// ---------------------------------------------------------------------------------------------
// Record helpers
// ---------------------------------------------------------------------------------------------

/** Explicit field copy: never persist stray properties a caller happened to pass in. */
function toRecord(data: StoredSession): StoredSession {
  return {
    sub: data.sub,
    orgId: data.orgId,
    orgKind: data.orgKind,
    partyId: data.partyId,
    roles: [...data.roles],
    accessToken: data.accessToken,
    ...(data.refreshToken !== undefined ? { refreshToken: data.refreshToken } : {}),
    ...(data.idToken !== undefined ? { idToken: data.idToken } : {}),
    accessExp: data.accessExp,
    createdAt: data.createdAt,
    lastSeenAt: data.lastSeenAt,
    ...(data.signOutMark !== undefined ? { signOutMark: data.signOutMark } : {}),
    ...(data.app !== undefined ? { app: data.app } : {}),
    ...(data.ip !== undefined ? { ip: data.ip } : {}),
    ...(data.userAgent !== undefined ? { userAgent: data.userAgent } : {}),
  };
}

/** Returns null for anything that is not a well-formed record (corrupt or tampered data). */
function parseRecord(raw: string): StoredSession | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = StoredSessionSchema.safeParse(json);
  if (!parsed.success) return null;
  const { refreshToken, idToken, signOutMark, app, ip, userAgent, ...rest } = parsed.data;
  return toRecord({
    ...rest,
    ...(refreshToken !== undefined ? { refreshToken } : {}),
    ...(idToken !== undefined ? { idToken } : {}),
    ...(signOutMark !== undefined ? { signOutMark } : {}),
    ...(app !== undefined ? { app } : {}),
    ...(ip !== undefined ? { ip } : {}),
    ...(userAgent !== undefined ? { userAgent } : {}),
  });
}

/** Built from the env on each call, so it never outlives a reset env in tests. */
function keyring(): Keyring {
  const env = getEnv();
  return {
    currentId: env.SESSION_ENC_KEY_ID,
    keys: new Map([[env.SESSION_ENC_KEY_ID, Buffer.from(env.SESSION_ENC_KEY, 'base64')]]),
  };
}

/** The stored form of a record: encrypted, and bound to the session's Valkey key. */
function seal(id: string, record: StoredSession): string {
  return sealSessionValue(JSON.stringify(record), sessionKey(id), keyring());
}

/**
 * Decrypts and parses a stored value, or null. A value that does not decrypt (old plaintext
 * format, another key, tampering) counts as no session. Only the event name is logged.
 */
function unseal(id: string, raw: string): StoredSession | null {
  const plaintext = openSessionValue(raw, sessionKey(id), keyring());
  if (plaintext === null) {
    console.warn(JSON.stringify({ event: 'session.decrypt_failed' }));
    return null;
  }
  return parseRecord(plaintext);
}

/** Seconds the key may live: whichever of the idle and absolute limits comes first. */
function ttlFor(record: StoredSession, now: number): number {
  const idleLeft = IDLE_SECONDS - (now - record.lastSeenAt);
  const absoluteLeft = ABSOLUTE_SECONDS - (now - record.createdAt);
  return Math.min(idleLeft, absoluteLeft);
}

function isExpired(record: StoredSession, now: number): boolean {
  return now - record.lastSeenAt >= IDLE_SECONDS || now - record.createdAt >= ABSOLUTE_SECONDS;
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/**
 * Adds a new session to the person's index set (C08's session list) and drops this app's members whose session key
 * is gone. Best effort: the session works without it, so a failure logs one line and does not fail the sign-in.
 */
async function indexSession(client: Redis, sub: string, ref: string): Promise<void> {
  const key = sessionIndexKey(sub);
  const prefix = `${SESSION_APP}:`;
  try {
    const members = await client.smembers(key);
    const stale: string[] = [];
    for (const member of members) {
      if (!member.startsWith(prefix)) continue;
      if ((await client.exists(`pt:sess:${member.slice(prefix.length)}`)) === 0) stale.push(member);
    }
    if (stale.length > 0) await client.srem(key, ...stale);
    await client.sadd(key, `${prefix}${ref}`);
    await client.expire(key, ABSOLUTE_SECONDS);
  } catch (err) {
    console.warn(
      JSON.stringify({ event: 'session.index_write_failed', category: errorCategory(err) }),
    );
  }
}

/** Stores a new session and returns its id. The caller sets the cookie with `setSessionCookie`. */
export async function createSession(
  data: Omit<
    StoredSession,
    'createdAt' | 'lastSeenAt' | 'signOutMark' | 'app' | 'ip' | 'userAgent'
  >,
  seen: { ip?: string | null; userAgent?: string | null } = {},
): Promise<string> {
  const id = randomBytes(32).toString('base64url');
  const client = await readyRedis();
  // The mark as it is now: a sign-out written from here on ends this session too.
  const mark = await client.get(signOutMarkKey(data.sub));
  const now = nowSeconds();
  const record = toRecord({
    ...data,
    createdAt: now,
    lastSeenAt: now,
    ...(mark !== null ? { signOutMark: mark } : {}),
    app: SESSION_APP,
    ip: seen.ip ?? null,
    userAgent:
      seen.userAgent === undefined || seen.userAgent === null
        ? null
        : seen.userAgent.slice(0, MAX_USER_AGENT_LENGTH),
  });
  // NX: a collision on 256 random bits is not a real risk, but never overwrite an existing session.
  const ok = await client.set(sessionKey(id), seal(id, record), 'EX', ttlFor(record, now), 'NX');
  if (ok !== 'OK') throw new Error('session id collision');
  await indexSession(client, data.sub, hashId(id));
  return id;
}

export async function setSessionCookie(id: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, id, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: ABSOLUTE_SECONDS,
  });
}

/**
 * Expire the cookie with the same attributes it was set with. `cookies().delete()` would send
 * a Set-Cookie without `Secure`, and browsers ignore that for a `__Host-` name, leaving the
 * old cookie in place.
 */
export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
}

export async function destroySession(id: string): Promise<void> {
  if (!SESSION_ID_PATTERN.test(id)) return;
  await (await readyRedis()).del(sessionKey(id));
}

/**
 * Reads a live record's ID token by its cookie id: for logout, which needs it as `id_token_hint`
 * before it destroys the record, and for the step-up routes, which forward it to the API. Unlike
 * `getSession` it never slides the TTL, refreshes or deletes anything. Null for a malformed id, a
 * missing, undecryptable or expired record.
 *
 * Throws on Valkey errors: the caller logs only the error name (ioredis errors carry the
 * command arguments).
 */
export async function peekSession(id: string): Promise<{ idToken?: string } | null> {
  if (!SESSION_ID_PATTERN.test(id)) return null;
  const raw = await (await readyRedis()).get(sessionKey(id));
  if (raw === null) return null;
  const record = unseal(id, raw);
  if (!record || isExpired(record, nowSeconds())) return null;
  return record.idToken !== undefined ? { idToken: record.idToken } : {};
}

/**
 * Whether this browser is still signed in, for the idle-tab session watch (PROD-U40). Reads the record and the
 * sign-out mark only: it never refreshes, slides or deletes anything, so a poll near the end of the access token
 * cannot spend the refresh token or end a valid session while the sign-in service is down. A token that ran out is
 * still `signed-in`; the next page load refreshes it as usual.
 *
 * Throws SessionUnavailableError when Valkey cannot say.
 */
export async function sessionStatus(): Promise<'signed-in' | 'signed-out'> {
  const id = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!id || !SESSION_ID_PATTERN.test(id)) return 'signed-out';
  const started = performance.now();
  const raw = await readSessionValue(id, started);
  if (raw === null) return 'signed-out';
  const record = unseal(id, raw);
  if (!record || isExpired(record, nowSeconds())) return 'signed-out';
  return (await signedOutSince(id, record, started)) ? 'signed-out' : 'signed-in';
}

/** Total time one request may spend reading its session record, including the one retry. */
const READ_DEADLINE_MS = 2000;

/** Where a store failure happened. `cleanup` is the best-effort delete of an invalid record. */
type StoreStage = 'read' | 'sign_out_mark' | 'slide' | 'rotate' | 'cleanup';
/** What the failure meant for this request. */
type StoreOutcome = 'unavailable' | 'kept' | 'signed_out';

/**
 * One structured line per store failure. Only allow-listed values: never the error message
 * (ioredis errors carry the command arguments, which here include the session key and the stored
 * record with its tokens), never a key name or cookie value.
 */
function logStoreFailure(
  stage: StoreStage,
  outcome: StoreOutcome,
  started: number,
  err: unknown,
): void {
  console.warn(
    JSON.stringify({
      event: 'session.valkey_error',
      stage,
      outcome,
      elapsedMs: Math.round(performance.now() - started),
      clientStatus: clientStatus(redis),
      category: errorCategory(err),
    }),
  );
}

/**
 * Resolves the session from the cookie: the session, or null when there definitively is none.
 *
 * Null means "sign in": no cookie, a malformed id, no record, a record that does not decrypt or
 * parse, an idle- or absolute-expired record (which is destroyed), or a failed token refresh
 * (which destroys the session). It never writes cookies: Server Components may not, so a dead
 * cookie is left for the next sign-in or logout to overwrite.
 *
 * Throws SessionUnavailableError when Valkey cannot say (CR-03 still holds: never a signed-in
 * answer without a record that was read). The cookie and the record are left alone, callers show
 * a retryable notice (pages) or answer 503 (Route Handlers), and nothing protected is served. A
 * transient store failure must not log the user out, which is what returning null used to do.
 *
 * The read gets one readiness-aware retry within READ_DEADLINE_MS. A failed slide is not retried:
 * it keeps the session as read (the TTL catches up on the next request). The refresh itself is
 * never repeated, because that would spend a rotated refresh token twice; only the write of the
 * rotated tokens is retried once (up to about 2 s more: the ready wait plus the command timeout).
 * If that also fails, the current token is kept while it is still valid.
 */
export function getSession(options?: GetSessionOptions): Promise<Session | null> {
  return readSessionOncePerRender(options?.slide ?? true);
}

/** `getSession` options. */
export interface GetSessionOptions {
  /**
   * Whether this read counts as activity and moves the idle timer (default true). Background
   * polls (badge counts, notifications, telemetry) pass false: they still refresh tokens, but a
   * tab left open must not keep the session alive.
   */
  slide?: boolean;
}

/**
 * React's `cache` shares one result per server render, so a layout and its pages that each ask
 * for the session read Valkey once. The argument is a boolean, so both variants cache by value.
 * Outside a render (Route Handlers, tests) it calls through.
 */
const readSessionOncePerRender = cache(async (slide: boolean): Promise<Session | null> => {
  const id = (await cookies()).get(SESSION_COOKIE)?.value;
  // Validate before building a Redis key from browser input.
  if (!id || !SESSION_ID_PATTERN.test(id)) return null;

  const started = performance.now();
  const raw = await readSessionValue(id, started);
  if (raw === null) return null;
  return resolveRecord(id, raw, started, slide);
});

/**
 * GET of the session record, with one retry after waiting for the client to be ready again
 * (a dropped connection reconnects in the background). Throws SessionUnavailableError when
 * neither attempt answers before the deadline.
 */
async function readSessionValue(id: string, started: number): Promise<string | null> {
  const left = () => READ_DEADLINE_MS - (performance.now() - started);
  let lastError: unknown;
  for (let attempt = 0; attempt < 2 && left() > 0; attempt++) {
    try {
      const client = await whenReady(getRedis(), Math.min(CONNECT_WAIT_MS, left()));
      return await withDeadline(client.get(sessionKey(id)), left());
    } catch (err) {
      lastError = err;
    }
  }
  logStoreFailure('read', 'unavailable', started, lastError);
  throw new SessionUnavailableError();
}

/** Deletes an invalid or expired record. The user is signed out whether or not the delete lands. */
async function destroyQuietly(id: string, started: number): Promise<void> {
  try {
    await destroySession(id);
  } catch (err) {
    logStoreFailure('cleanup', 'signed_out', started, err);
  }
}

/** How long the sign-out mark read may take, readiness wait included. */
const MARK_READ_DEADLINE_MS = 1000;

/**
 * True when the person was signed out everywhere after this session started (their sign-out mark changed) or this one
 * session was revoked (`sessionRevokeKey`). A read that fails or times out throws SessionUnavailableError, so a store
 * outage neither signs the person out nor serves a session that may have been ended.
 */
async function signedOutSince(
  id: string,
  record: StoredSession,
  started: number,
): Promise<boolean> {
  let mark: string | null;
  let revoked: string | null;
  try {
    const client = await whenReady(getRedis(), MARK_READ_DEADLINE_MS);
    [mark, revoked] = await withDeadline(
      Promise.all([
        client.get(signOutMarkKey(record.sub)),
        client.get(sessionRevokeKey(hashId(id))),
      ]),
      MARK_READ_DEADLINE_MS,
    );
  } catch (err) {
    logStoreFailure('sign_out_mark', 'unavailable', started, err);
    throw new SessionUnavailableError();
  }
  return revoked !== null || (mark ?? undefined) !== record.signOutMark;
}

/** The rest of `getSession` once the record was read: expiry, sign-out mark, refresh and the sliding TTL. */
async function resolveRecord(
  id: string,
  raw: string,
  started: number,
  slide: boolean,
): Promise<Session | null> {
  const record = unseal(id, raw);
  const now = nowSeconds();
  if (!record || isExpired(record, now) || (await signedOutSince(id, record, started))) {
    await destroyQuietly(id, started);
    return null;
  }

  if (record.accessExp - now < REFRESH_MARGIN_SECONDS) {
    let refreshed: StoredSession | null;
    try {
      refreshed = await refreshUnderLock(id, record, now, started, slide);
    } catch (err) {
      // The sign-out mark could not be read again: the session may have been ended, so it is not served.
      if (err instanceof SessionUnavailableError) throw err;
      // Valkey failed around the refresh. The record we read is valid; use its access token while
      // it lasts. Never retry: the refresh may already have rotated the refresh token.
      if (record.accessExp > nowSeconds() && !isExpired(record, nowSeconds())) {
        logStoreFailure('rotate', 'kept', started, err);
        return toSession(id, record);
      }
      logStoreFailure('rotate', 'unavailable', started, err);
      throw new SessionUnavailableError();
    }
    return refreshed ? toSession(id, refreshed) : null;
  }

  // A background read leaves the idle timer alone, and so does a read right after a write.
  if (!slide || now - record.lastSeenAt < SLIDE_MIN_INTERVAL_SECONDS) {
    return toSession(id, record);
  }

  const client = getRedis();
  const slid: StoredSession = { ...record, lastSeenAt: now };
  let written: unknown;
  try {
    written = await client.eval(
      CAS_SCRIPT,
      1,
      sessionKey(id),
      raw,
      seal(id, slid),
      String(ttlFor(slid, now)),
    );
  } catch (err) {
    // The read proved the session valid; only its idle timer did not move. Keep the user in.
    logStoreFailure('slide', 'kept', started, err);
    return toSession(id, record);
  }
  if (written === 'OK') return toSession(id, slid);

  // The record changed under us: deleted (logout) or rewritten by a concurrent request, which
  // already slid it. Trust what is there now rather than overwrite it.
  let latestRaw: string | null;
  try {
    latestRaw = await client.get(sessionKey(id));
  } catch (err) {
    // A logout may have just deleted it, so the earlier read no longer proves anything.
    logStoreFailure('read', 'unavailable', started, err);
    throw new SessionUnavailableError();
  }
  const latest = latestRaw === null ? null : unseal(id, latestRaw);
  if (!latest || isExpired(latest, now)) return null;
  return toSession(id, latest);
}

/**
 * Stores a refreshed record only over the value it was built from (CAS). When a concurrent request changed the
 * record meanwhile (a slide), the newer `lastSeenAt` is kept and the write is tried again; a deleted record (logout)
 * is never brought back. The provider has already rotated the refresh token, so a dropped connection is retried once.
 */
async function writeRefreshed(
  client: Redis,
  id: string,
  expectedRaw: string,
  updated: StoredSession,
  now: number,
  started: number,
): Promise<StoredSession | null> {
  let expected = expectedRaw;
  let next = updated;
  const casWrite = async (): Promise<unknown> => {
    const args = [sessionKey(id), expected, seal(id, next), String(ttlFor(next, now))] as const;
    try {
      return await client.eval(CAS_SCRIPT, 1, ...args);
    } catch {
      return await (await whenReady(client)).eval(CAS_SCRIPT, 1, ...args);
    }
  };
  for (let attempt = 0; attempt < REFRESH_WRITE_ATTEMPTS; attempt++) {
    if ((await casWrite()) === 'OK') return next;
    let currentRaw: string | null;
    try {
      currentRaw = await client.get(sessionKey(id));
    } catch (err) {
      // The record changed under us, perhaps by a logout, so the earlier read no longer proves the session valid.
      logStoreFailure('read', 'unavailable', started, err);
      throw new SessionUnavailableError();
    }
    if (currentRaw === null) return null;
    const current = unseal(id, currentRaw);
    if (!current || isExpired(current, now)) return null;
    next = toRecord({ ...next, lastSeenAt: Math.max(next.lastSeenAt, current.lastSeenAt) });
    expected = currentRaw;
  }
  // Last resort, as before CAS: XX, so a concurrent logout is still not undone.
  const written = await client.set(sessionKey(id), seal(id, next), 'EX', ttlFor(next, now), 'XX');
  return written === 'OK' ? next : null;
}

/**
 * ZITADEL rotates refresh tokens, so two requests refreshing at once would spend the same token
 * twice and the loser would destroy a valid session. One request takes a short lock and
 * refreshes. The others keep using the current access token while it is still valid.
 */
async function refreshUnderLock(
  id: string,
  stale: StoredSession,
  now: number,
  started: number,
  slide: boolean,
): Promise<StoredSession | null> {
  const client = await readyRedis();
  const lockToken = randomBytes(16).toString('base64url');
  const locked = await client.set(refreshLockKey(id), lockToken, 'PX', REFRESH_LOCK_MS, 'NX');
  if (locked !== 'OK') {
    return stale.accessExp > now ? stale : null;
  }

  try {
    // Re-read inside the lock: another request may have finished a refresh since our first read.
    const latestRaw = await client.get(sessionKey(id));
    const latest = latestRaw === null ? null : unseal(id, latestRaw);
    if (!latest || isExpired(latest, now)) {
      await destroyQuietly(id, started);
      return null;
    }
    if (latest.accessExp - now >= REFRESH_MARGIN_SECONDS) return latest;
    // Checked again just before the refresh token is spent: a sign-out since the first check must not be outrun.
    if (await signedOutSince(id, latest, started)) {
      await destroyQuietly(id, started);
      return null;
    }

    if (latest.refreshToken === undefined) {
      // No way to get a fresh token: treat it as a failed refresh.
      await destroyQuietly(id, started);
      return null;
    }

    let tokens: Awaited<ReturnType<typeof refreshTokens>>;
    try {
      tokens = await refreshTokens(latest.refreshToken);
    } catch {
      // Deliberately not logging the error: it can echo request parameters, including the token.
      await destroyQuietly(id, started);
      return null;
    }

    // A sign-out written while the tokens were being exchanged ends the session before it gets them.
    if (await signedOutSince(id, latest, started)) {
      await destroyQuietly(id, started);
      return null;
    }

    const updated = toRecord({
      ...latest,
      accessToken: tokens.accessToken,
      accessExp: tokens.accessExp,
      // Keep the old values when the provider does not send new ones.
      ...(tokens.refreshToken !== undefined ? { refreshToken: tokens.refreshToken } : {}),
      ...(tokens.idToken !== undefined ? { idToken: tokens.idToken } : {}),
      // A background read that happens to refresh the token must not renew the idle timer.
      lastSeenAt: slide ? now : latest.lastSeenAt,
    });
    // `latest` was parsed from latestRaw, so it is not null here.
    return await writeRefreshed(client, id, latestRaw as string, updated, now, started);
  } finally {
    // Best effort: the lock expires by itself after REFRESH_LOCK_MS, and a failed unlock must not
    // turn a stored refresh into an error.
    await client.eval(UNLOCK_SCRIPT, 1, refreshLockKey(id), lockToken).catch(() => undefined);
  }
}

/** The public form: never carries the ID token (see StoredSession) or the sign-in client details. */
function toSession(id: string, record: StoredSession): Session {
  const {
    idToken: _idToken,
    signOutMark: _signOutMark,
    app: _app,
    ip: _ip,
    userAgent: _userAgent,
    ...rest
  } = toRecord(record);
  return { id, ...rest };
}

// ---------------------------------------------------------------------------------------------
// returnTo sanitising
// ---------------------------------------------------------------------------------------------

const RETURN_TO_BASE = 'https://portal.invalid';
const MAX_RETURN_TO_LENGTH = 2048;
/** More nested percent-encoding than this is not a real link; refuse it. */
const MAX_DECODE_ROUNDS = 4;

/**
 * True for a same-origin path: one leading `/`, then no second `/`, no backslash anywhere and no
 * control characters. Browsers treat `//host` and `/\host` as a different host, and silently
 * drop tabs and newlines, which would turn `/\t/evil` into `//evil`.
 */
function isLocalPath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (ch === '\\' || code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

/**
 * Returns `raw` if it is a same-origin relative path, else `/`. Used for post-login redirects,
 * where an attacker-controlled value would otherwise be an open redirect.
 *
 * Every percent-decoded layer is checked too (`/%2f%2fevil`, `/%5cevil`), because a proxy or a
 * later redirect may decode the value again. The URL-normalised result is checked last, since
 * dot segments can collapse a harmless-looking input (`/a/..//evil`) into `//evil`.
 */
export function safeReturnTo(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RETURN_TO_LENGTH) return '/';
  if (!isLocalPathAtEveryDecoding(raw)) return '/';

  let url: URL;
  try {
    url = new URL(raw, RETURN_TO_BASE);
  } catch {
    return '/';
  }
  if (url.origin !== RETURN_TO_BASE) return '/';
  const normalised = url.pathname + url.search + url.hash;
  // Normalising percent-encodes spaces and non-ASCII, so the answer can outgrow the limit; refuse it here, or the
  // callback's second check would refuse it there.
  if (normalised.length > MAX_RETURN_TO_LENGTH) return '/';
  // Normalising can expose a new prefix: `/.%2e/%2fevil` becomes `/%2fevil`, which decodes to
  // `//evil`. So the output gets the same layered check as the input.
  return isLocalPathAtEveryDecoding(normalised) ? normalised : '/';
}

/**
 * Where a signed-out visitor goes to sign in: the login route, with the page they asked for as `returnTo` when it
 * passes `safeReturnTo`, else `fallback`.
 */
export function signInPath(requested: string | null, fallback = '/'): string {
  const path = safeReturnTo(requested);
  return `/auth/login?returnTo=${encodeURIComponent(path === '/' ? fallback : path)}`;
}

const ESCAPE_RUN = /(?:%[0-9A-Fa-f]{2})+/g;
/** An encoded `#`, `.`, `?` or `\`, or `%25` followed by two hex digits (an escape of an escape). */
const HIDDEN_STRUCTURE = /%(?:2[3Ee]|3[Ff]|5[Cc])|%25[0-9A-Fa-f]{2}/;

/**
 * One layer of percent-decoding that keeps a literal `%` (one not followed by two hex digits, such as the
 * `%` that `%25` decodes to) as it is. Each run of escapes decodes as UTF-8.
 *
 * In the path, a run that is not valid UTF-8 (`%E0%A4`, the overlong `/` `%C0%AF`) makes the answer null, so
 * the value is refused rather than guessed at. In the query and fragment, which cannot change where a link
 * goes, such a run is data (`?q=50%25cash` decodes to `?q=50%cash`, whose `%ca` is not an escape); only its
 * ASCII escapes are decoded, so a control character or `/` hidden in it is still seen.
 */
function decodePercentLayer(value: string): string | null {
  const cut = value.search(/[?#]/);
  const path = cut === -1 ? value : value.slice(0, cut);
  const rest = cut === -1 ? '' : value.slice(cut);
  // Only full decoding is modelled. A decoder that decodes some escapes and not others (decodeURI, a proxy that
  // decodes unreserved characters only) could turn an encoded `?`, `#`, `.` or `\`, or an escape of an escape,
  // into structure in an order we never checked. A path has no honest need for those, so they are refused.
  if (HIDDEN_STRUCTURE.test(path)) return null;
  let decodedPath: string;
  try {
    decodedPath = path.replace(ESCAPE_RUN, (run) => decodeURIComponent(run));
  } catch {
    return null;
  }
  const decodedRest = rest.replace(ESCAPE_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%[0-7][0-9A-Fa-f]/g, (escape) =>
        String.fromCharCode(parseInt(escape.slice(1), 16)),
      );
    }
  });
  return decodedPath + decodedRest;
}

/** The value resolved against the fixed base, as a browser would: dot segments gone. Null if it leaves the base. */
function normalisedPath(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value, RETURN_TO_BASE);
  } catch {
    return null;
  }
  return url.origin === RETURN_TO_BASE ? url.pathname + url.search + url.hash : null;
}

/**
 * True when `ok` holds for every form a later decoder or URL parser could make of the value: each percent-decoded
 * layer and each normalised one, reached in any order. Order matters: `/x%252fy/%252e%252e/%252f%252fevil` stays
 * local when decoded twice and then normalised, but decode, normalise, decode gives `//evil`. False too when a path
 * escape is not valid UTF-8, a form leaves the fixed base, or decoding has not settled after `MAX_DECODE_ROUNDS`.
 */
function everyReachableForm(value: string, ok: (form: string) => boolean): boolean {
  const seen = new Set<string>();
  let frontier = [value];
  for (let round = 0; frontier.length > 0; round++) {
    const next: string[] = [];
    for (const form of frontier) {
      const normal = normalisedPath(form);
      if (normal === null) return false;
      for (const shape of [form, normal]) {
        if (!ok(shape)) return false;
        if (seen.has(shape)) continue;
        seen.add(shape);
        const decoded = decodePercentLayer(shape);
        if (decoded === null) return false;
        if (decoded !== shape) next.push(decoded);
      }
    }
    if (next.length > 0 && round >= MAX_DECODE_ROUNDS) return false;
    frontier = next;
  }
  return true;
}

/** `isLocalPath` holds for every decoded and normalised form of the value (`everyReachableForm`). */
function isLocalPathAtEveryDecoding(value: string): boolean {
  return everyReachableForm(value, isLocalPath);
}
