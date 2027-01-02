import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { sessionIndexKey, sessionRevokeKey, signOutMarkKey } from '@bos/contracts';
import { Redis } from 'ioredis';
import { z } from 'zod';

import { diagOptInOverrideKey } from './activity-policy';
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

/** Server-resolved internal UUID binding and opt-in flag for diagnostics. */
export interface DiagnosticsBinding {
  tenantId: string;
  organizationId: string;
  userId: string;
  optIn: boolean;
  /** When this binding was last validated against the authenticated API preference lookup (epoch ms). */
  expiresAtMs?: number;
}

/** The env keys the store and the sign-in client read. Each app passes its own validated env. */
export interface BffEnv {
  VALKEY_URL: string;
  SESSION_ENC_KEY: string;
  SESSION_ENC_KEY_ID: string;
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  OIDC_CLIENT_SECRET: string;
  OIDC_REDIRECT_URI: string;
  OIDC_AUDIENCE: string;
  /** States one process may claim in a minute (oidc-client LOGIN_CLAIMS_PER_MINUTE); absent means the default. */
  BOS_LOGIN_CLAIMS_PER_MINUTE?: number | undefined;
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
  /** When the session was created and last seen (epoch seconds). */
  createdAt: number;
  lastSeenAt: number;
  /** Random diagnostic alias separate from the session id and its Valkey lookup digest. */
  diagAlias?: string;
  /** Server-resolved internal UUID binding and opt-in flag (populated at bootstrap, zero warm DB hits). */
  diagBinding?: DiagnosticsBinding;
}

/** Token-free identity projection returned by `readForDiagnostics`. Never carries OIDC tokens. */
export interface DiagnosticsSessionProjection {
  sub: string;
  orgId: string;
  orgKind: OrgKind;
  partyId?: string;
  roles: string[];
  diagAlias?: string;
  diagBinding?: DiagnosticsBinding;
  createdAt: number;
  lastSeenAt: number;
  accessExp: number;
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
  readonly getRedis: () => Redis;
  readonly __setRedisForTests: (client: Redis | undefined) => void;
  readonly createSession: (
    data: NewSessionData,
    seen?: { ip?: string | null; userAgent?: string | null },
  ) => Promise<string>;
  readonly setSessionCookie: (id: string) => Promise<void>;
  readonly clearSessionCookie: () => Promise<void>;
  readonly destroySession: (id: string) => Promise<void>;
  readonly peekSession: (id: string) => Promise<{ idToken?: string } | null>;
  /** Start and last-seen times of this app's sessions, by ref. A ref with no readable record is left out. */
  readonly sessionTimes: (refs: readonly string[]) => Promise<Map<string, SessionTimes>>;
  readonly getSession: (options?: GetSessionOptions) => Promise<S | null>;
  readonly sessionStatus: () => Promise<'signed-in' | 'signed-out'>;
  /**
   * Verifies the session cookie, idle/absolute expiry (including privileged 900 s idle),
   * sign-out mark and revoke key, returning a token-free identity projection without
   * refreshing tokens, sliding TTL, or writing presence. Returns null when invalid/expired.
   */
  readonly readForDiagnostics: () => Promise<DiagnosticsSessionProjection | null>;
  /**
   * Stores the server-resolved diagnostics binding on the current session without refreshing tokens,
   * sliding the idle timer or extending the record TTL. Validates the session's subject and rotates
   * the diagnostic alias when the acting entity changes.
   */
  readonly setDiagBinding: (binding: DiagnosticsBinding, expectedSub: string) => Promise<boolean>;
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

/** The session ref of a session id: the SHA-256 hex the store uses in its key (C08: "This device", sign-in log). */
export function sessionRef(id: string): string {
  return hashId(id);
}

/** Start and last-seen times of one session, epoch seconds (C08 session list). */
export interface SessionTimes {
  /** When the session was created and last seen (epoch seconds). */
  createdAt: number;
  lastSeenAt: number;
  /** Random diagnostic alias separate from the session id and its Valkey lookup digest. */
  diagAlias?: string;
  /** Server-resolved internal UUID binding and opt-in flag (populated at bootstrap, zero warm DB hits). */
  diagBinding?: DiagnosticsBinding;
}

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
  config: SessionStoreConfig,
): SessionStore<S> {
  const KEY_PREFIX = config.app === 'workspace' ? 'ws' : 'pt';
  /** Which app wrote a session record; also the prefix of its member in the person's index set. */
  const SESSION_APP = config.app;
  /** `__Host-` makes the browser insist on Secure, Path=/ and no Domain, so no subdomain can plant or read it. */
  const SESSION_COOKIE = config.sessionCookie;
  const UnavailableError = config.unavailableError;

  const StoredSessionSchema = z.object({
    sub: z.string().min(1),
    orgId: z.string().min(1),
    orgKind: z.enum(config.orgKinds),
    ...(config.partyRequired ? { partyId: z.guid() } : {}),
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
    diagAlias: z.string().uuid().optional(),
    diagBinding: z
      .object({
        tenantId: z.string().uuid(),
        organizationId: z.string().uuid(),
        userId: z.string().uuid(),
        optIn: z.boolean(),
        expiresAtMs: z.number().int().optional(),
      })
      .optional(),
  });

  let redis: Redis | undefined;

  const sessionKey = (id: string) => `${KEY_PREFIX}:sess:${hashId(id)}`;
  const refreshLockKey = (id: string) => `${sessionKey(id)}:refresh`;

  // -------------------------------------------------------------------------------------------
  // Redis
  // -------------------------------------------------------------------------------------------

  /** One shared connection per process, created on first use (so `next build` needs no Valkey). */
  function getRedis(): Redis {
    if (!redis) {
      redis = new Redis(config.env().VALKEY_URL, { ...VALKEY_CLIENT_OPTIONS });
      onClientError(redis, 'session');
    }
    return redis;
  }

  /** `getRedis()` once it can take commands; see `whenReady`. */
  function readyRedis(): Promise<Redis> {
    return whenReady(getRedis());
  }

  /** Tests only: inject an ioredis-mock instance, or pass undefined to drop the injected one. */
  function __setRedisForTests(client: Redis | undefined): void {
    redis = client;
  }

  // -------------------------------------------------------------------------------------------
  // Record helpers
  // -------------------------------------------------------------------------------------------

  /** Explicit field copy: never persist stray properties a caller happened to pass in. */
  function toRecord(data: StoredSession): StoredSession {
    return {
      sub: data.sub,
      orgId: data.orgId,
      orgKind: data.orgKind,
      ...(config.partyRequired && data.partyId !== undefined ? { partyId: data.partyId } : {}),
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
      ...(data.diagAlias !== undefined ? { diagAlias: data.diagAlias } : {}),
      ...(data.diagBinding !== undefined ? { diagBinding: data.diagBinding } : {}),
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
    const {
      partyId,
      refreshToken,
      idToken,
      signOutMark,
      app,
      ip,
      userAgent,
      diagAlias,
      diagBinding,
      ...rest
    } = parsed.data as z.infer<typeof StoredSessionSchema> & { partyId?: string };
    const normalizedBinding: DiagnosticsBinding | undefined =
      diagBinding === undefined
        ? undefined
        : {
            tenantId: diagBinding.tenantId,
            organizationId: diagBinding.organizationId,
            userId: diagBinding.userId,
            optIn: diagBinding.optIn,
            ...(diagBinding.expiresAtMs !== undefined ? { expiresAtMs: diagBinding.expiresAtMs } : {}),
          };
    return toRecord({
      ...rest,
      ...(partyId !== undefined ? { partyId } : {}),
      ...(refreshToken !== undefined ? { refreshToken } : {}),
      ...(idToken !== undefined ? { idToken } : {}),
      ...(signOutMark !== undefined ? { signOutMark } : {}),
      ...(app !== undefined ? { app } : {}),
      ...(ip !== undefined ? { ip } : {}),
      ...(userAgent !== undefined ? { userAgent } : {}),
      ...(diagAlias !== undefined ? { diagAlias } : {}),
      ...(normalizedBinding !== undefined ? { diagBinding: normalizedBinding } : {}),
    });
  }

  /** Built from the env on each call, so it never outlives a reset env in tests. */
  function keyring(): Keyring {
    const env = config.env();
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
    const { idle, absolute } = config.limits(record.roles);
    const idleLeft = idle - (now - record.lastSeenAt);
    const absoluteLeft = absolute - (now - record.createdAt);
    return Math.min(idleLeft, absoluteLeft);
  }

  function isExpired(record: StoredSession, now: number): boolean {
    const { idle, absolute } = config.limits(record.roles);
    return now - record.lastSeenAt >= idle || now - record.createdAt >= absolute;
  }

  // -------------------------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------------------------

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
        if ((await client.exists(`${KEY_PREFIX}:sess:${member.slice(prefix.length)}`)) === 0)
          stale.push(member);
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
  async function createSession(
    data: NewSessionData,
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
      diagAlias: data.diagAlias ?? randomUUID(),
    });
    // NX: a collision on 256 random bits is not a real risk, but never overwrite an existing session.
    const ok = await client.set(sessionKey(id), seal(id, record), 'EX', ttlFor(record, now), 'NX');
    if (ok !== 'OK') throw new Error('session id collision');
    await indexSession(client, data.sub, hashId(id));
    return id;
  }

  async function setSessionCookie(id: string): Promise<void> {
    (await config.cookies()).set(SESSION_COOKIE, id, {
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
  async function clearSessionCookie(): Promise<void> {
    (await config.cookies()).set(SESSION_COOKIE, '', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
  }

  async function destroySession(id: string): Promise<void> {
    if (!SESSION_ID_PATTERN.test(id)) return;
    await (await readyRedis()).del(sessionKey(id));
  }

  /**
   * Reads a live record's ID token by its cookie id: for logout, which needs it as `id_token_hint`
   * before it destroys the record, and for the portal's step-up routes, which forward it to the API.
   * Unlike `getSession` it never slides the TTL, refreshes or deletes anything. Null for a malformed
   * id, a missing, undecryptable or expired record.
   *
   * Throws on Valkey errors: the caller logs only the error name (ioredis errors carry the
   * command arguments).
   */
  async function peekSession(id: string): Promise<{ idToken?: string } | null> {
    if (!SESSION_ID_PATTERN.test(id)) return null;
    const raw = await (await readyRedis()).get(sessionKey(id));
    if (raw === null) return null;
    const record = unseal(id, raw);
    if (!record || isExpired(record, nowSeconds())) return null;
    return record.idToken !== undefined ? { idToken: record.idToken } : {};
  }

  async function sessionTimes(refs: readonly string[]): Promise<Map<string, SessionTimes>> {
    const wanted = refs.filter((ref) => /^[0-9a-f]{64}$/.test(ref));
    const times = new Map<string, SessionTimes>();
    if (wanted.length === 0) return times;

    const keys = wanted.map((ref) => `${KEY_PREFIX}:sess:${ref}`);
    let raws: Array<string | null>;
    try {
      const client = await whenReady(getRedis(), READ_DEADLINE_MS);
      raws = await withDeadline(client.mget(...keys), READ_DEADLINE_MS);
    } catch {
      console.warn(JSON.stringify({ event: 'session.times_read_failed' }));
      throw new UnavailableError();
    }

    for (let index = 0; index < wanted.length; index += 1) {
      const raw = raws[index];
      if (raw === null || raw === undefined) continue;
      const key = keys[index];
      const ref = wanted[index];
      if (key === undefined || ref === undefined) continue;
      const plain = openSessionValue(raw, key, keyring());
      if (plain === null) continue;
      const record = parseRecord(plain);
      if (record === null) continue;
      times.set(ref, { createdAt: record.createdAt, lastSeenAt: record.lastSeenAt });
    }
    return times;
  }

  /**
   * Whether this browser is still signed in, for the idle-tab session watch (PROD-U40). Reads the record and the
   * sign-out mark only: it never refreshes, slides or deletes anything, so a poll near the end of the access token
   * cannot spend the refresh token or end a valid session while the sign-in service is down. A token that ran out is
   * still `signed-in`; the next page load refreshes it as usual.
   *
   * Throws SessionUnavailableError when Valkey cannot say.
   */
  async function sessionStatus(): Promise<'signed-in' | 'signed-out'> {
    const id = (await config.cookies()).get(SESSION_COOKIE)?.value;
    if (!id || !SESSION_ID_PATTERN.test(id)) return 'signed-out';
    const started = performance.now();
    const raw = await readSessionValue(id, started);
    if (raw === null) return 'signed-out';
    const record = unseal(id, raw);
    if (!record || isExpired(record, nowSeconds())) return 'signed-out';
    return (await signedOutSince(id, record, started)) ? 'signed-out' : 'signed-in';
  }

  /** Reads the sign-out mark, revoke key and per-user opt-in override; any failure fails closed. */
  async function readDiagnosticsState(
    id: string,
    record: StoredSession,
    started: number,
  ): Promise<{ signedOut: boolean; optInOverride: boolean | undefined }> {
    let mark: string | null;
    let revoked: string | null;
    let override: string | null;
    const binding = record.diagBinding;
    try {
      const client = await whenReady(getRedis(), MARK_READ_DEADLINE_MS);
      [mark, revoked, override] = await withDeadline(
        Promise.all([
          client.get(signOutMarkKey(record.sub)),
          client.get(sessionRevokeKey(hashId(id))),
          binding !== undefined
            ? client.get(diagOptInOverrideKey(binding.tenantId, binding.userId))
            : Promise.resolve(null),
        ]),
        MARK_READ_DEADLINE_MS,
      );
    } catch (err) {
      logStoreFailure('sign_out_mark', 'unavailable', started, err);
      throw new UnavailableError();
    }
    return {
      signedOut: revoked !== null || (mark ?? undefined) !== record.signOutMark,
      optInOverride: override === '1' ? true : override === '0' ? false : undefined,
    };
  }

  async function readForDiagnostics(): Promise<DiagnosticsSessionProjection | null> {
    const id = (await config.cookies()).get(SESSION_COOKIE)?.value;
    if (!id || !SESSION_ID_PATTERN.test(id)) return null;
    const started = performance.now();
    const raw = await readSessionValue(id, started);
    if (raw === null) return null;
    const record = unseal(id, raw);
    if (!record || isExpired(record, nowSeconds())) return null;
    const { signedOut, optInOverride } = await readDiagnosticsState(id, record, started);
    if (signedOut) return null;
    let diagBinding: DiagnosticsBinding | undefined;
    if (record.diagBinding !== undefined) {
      diagBinding = {
        ...record.diagBinding,
        ...(optInOverride !== undefined ? { optIn: optInOverride } : {}),
      };
    }
    return {
      sub: record.sub,
      orgId: record.orgId,
      orgKind: record.orgKind,
      ...(record.partyId !== undefined ? { partyId: record.partyId } : {}),
      roles: [...record.roles],
      ...(record.diagAlias !== undefined ? { diagAlias: record.diagAlias } : {}),
      ...(diagBinding !== undefined ? { diagBinding } : {}),
      createdAt: record.createdAt,
      lastSeenAt: record.lastSeenAt,
      accessExp: record.accessExp,
    };
  }

  /**
   * Stores the trusted diagnostics binding on the current session. Reads and seals the record
   * without refreshing tokens, sliding `lastSeenAt` or extending the TTL; a different acting
   * entity rotates the diagnostic alias so stale tabs revalidate.
   */
  async function setDiagBinding(
    binding: DiagnosticsBinding,
    expectedSub: string,
  ): Promise<boolean> {
    const id = (await config.cookies()).get(SESSION_COOKIE)?.value;
    if (!id || !SESSION_ID_PATTERN.test(id)) return false;
    const started = performance.now();
    let client: Redis;
    try {
      client = await whenReady(getRedis(), MARK_READ_DEADLINE_MS);
    } catch (err) {
      logStoreFailure('read', 'unavailable', started, err);
      return false;
    }
    for (let attempt = 0; attempt < REFRESH_WRITE_ATTEMPTS; attempt += 1) {
      let raw: string | null;
      try {
        raw = await withDeadline(client.get(sessionKey(id)), MARK_READ_DEADLINE_MS);
      } catch (err) {
        logStoreFailure('read', 'unavailable', started, err);
        return false;
      }
      if (raw === null) return false;
      const record = unseal(id, raw);
      const now = nowSeconds();
      if (!record || isExpired(record, now) || record.sub !== expectedSub) return false;
      const existing = record.diagBinding;
      const same =
        existing !== undefined &&
        existing.tenantId === binding.tenantId &&
        existing.organizationId === binding.organizationId &&
        existing.userId === binding.userId &&
        existing.optIn === binding.optIn &&
        existing.expiresAtMs === binding.expiresAtMs;
      if (same) return true;
      const identityChanged =
        existing !== undefined &&
        (existing.tenantId !== binding.tenantId ||
          existing.organizationId !== binding.organizationId ||
          existing.userId !== binding.userId);
      const next = toRecord({
        ...record,
        diagBinding: { ...binding },
        ...(identityChanged ? { diagAlias: randomUUID() } : {}),
      });
      const ttl = ttlFor(record, now);
      if (ttl <= 0) return false;
      try {
        const written = await withDeadline(
          client.eval(CAS_SCRIPT, 1, sessionKey(id), raw, seal(id, next), String(ttl)),
          MARK_READ_DEADLINE_MS,
        );
        if (written === 'OK') return true;
      } catch (err) {
        logStoreFailure('slide', 'kept', started, err);
        return false;
      }
    }
    return false;
  }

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
  function getSession(options?: GetSessionOptions): Promise<S | null> {
    return readSessionOncePerRender(options?.slide ?? true);
  }

  /**
   * React's `cache` shares one result per server render, so a layout and its pages that each ask
   * for the session read Valkey once. The argument is a boolean, so both variants cache by value.
   * Outside a render (Route Handlers, tests) it calls through.
   */
  const readSessionOncePerRender = config.cache(async (slide: boolean): Promise<S | null> => {
    const id = (await config.cookies()).get(SESSION_COOKIE)?.value;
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
    throw new UnavailableError();
  }

  /** Deletes an invalid or expired record. The user is signed out whether or not the delete lands. */
  async function destroyQuietly(id: string, started: number): Promise<void> {
    try {
      await destroySession(id);
    } catch (err) {
      logStoreFailure('cleanup', 'signed_out', started, err);
    }
  }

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
      throw new UnavailableError();
    }
    return revoked !== null || (mark ?? undefined) !== record.signOutMark;
  }

  /** The rest of `getSession` once the record was read: expiry, sign-out mark, refresh and the sliding TTL. */
  async function resolveRecord(
    id: string,
    raw: string,
    started: number,
    slide: boolean,
  ): Promise<S | null> {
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
        if (err instanceof UnavailableError) throw err;
        // Valkey failed around the refresh. The record we read is valid; use its access token while
        // it lasts. Never retry: the refresh may already have rotated the refresh token.
        if (record.accessExp > nowSeconds() && !isExpired(record, nowSeconds())) {
          logStoreFailure('rotate', 'kept', started, err);
          return toSession(id, record);
        }
        logStoreFailure('rotate', 'unavailable', started, err);
        throw new UnavailableError();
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
      throw new UnavailableError();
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
        throw new UnavailableError();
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

      let tokens: OidcTokens;
      try {
        tokens = await config.refreshTokens(latest.refreshToken);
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
  function toSession(id: string, record: StoredSession): S {
    const {
      idToken: _idToken,
      signOutMark: _signOutMark,
      app: _app,
      ip: _ip,
      userAgent: _userAgent,
      ...rest
    } = toRecord(record);
    return { id, ...rest } as S;
  }

  return {
    SESSION_COOKIE,
    getRedis,
    __setRedisForTests,
    createSession,
    setSessionCookie,
    clearSessionCookie,
    destroySession,
    peekSession,
    sessionTimes,
    getSession,
    sessionStatus,
    readForDiagnostics,
    setDiagBinding,
  };
}
