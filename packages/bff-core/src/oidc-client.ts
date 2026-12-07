import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { ErrorBodySchema } from '@bos/contracts';
import type { Redis } from 'ioredis';
import * as client from 'openid-client';
import { z } from 'zod';

import {
  addPendingLogin,
  LOGIN_STATE_TTL_SECONDS,
  loginCookieAad,
  openLoginCookie,
  type PendingLogin,
  sealLoginCookie,
} from './login-cookie';
import { createLoginRateLimiter } from './login-rate-limit';
import { safeReturnTo } from './return-to';
import type { Keyring } from './session-crypto';
import { type BffApp, type BffEnv, IDLE_SECONDS, type OidcTokens } from './session-store';
import { whenReady } from './valkey-health';

/**
 * OIDC against ZITADEL with openid-client v6 (functional API), for the workspace and the portal
 * (`createOidcClient`, one client per app; each app has its own ZITADEL app and key prefix).
 *
 * Each app is a confidential client: Authorization Code + PKCE (S256), and the code exchange
 * and every refresh send OIDC_CLIENT_SECRET (client secret basic). A refresh token taken outside
 * this server is useless without that secret. State, nonce and the PKCE verifier travel in the
 * LOGIN_COOKIE, sealed with the session key (AES-256-GCM, AAD `ws:login` or `pt:login`), so starting a
 * sign-in stores nothing on the server.
 *
 * PKCE does not tie a login to a browser: anyone holding a valid `code&state` link could finish
 * it, so an attacker could send a victim their own callback link and sign the victim into the
 * attacker's account (login CSRF, CR-01). Only the browser that started the sign-in holds the cookie
 * entry for its state, and the callback completes only with that entry.
 */

/**
 * Requested scopes. `{aud}` is replaced with OIDC_AUDIENCE (the ZITADEL project id) when the
 * login URL is built. It stays a template so importing this module never reads the env, which
 * keeps `next build` working without the auth configuration.
 */
export const OIDC_SCOPES =
  'openid profile email offline_access urn:zitadel:iam:org:project:id:{aud}:aud urn:zitadel:iam:user:resourceowner';

/** openid-client's `randomState()` is 43 base64url chars; allow some slack, nothing else. */
const STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_LOGIN_HINT_LENGTH = 256;
const PROMPTS = new Set(['login', 'none', 'consent', 'select_account']);

/** Thirty days: longer than a ZITADEL browser session is kept, so the session cannot outlive the marker. */
const MARKER_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;
/** Each sign-in's own binding (`PendingLogin.b`): 32 random bytes, base64url. */
const LOGIN_BINDING_BYTES = 32;
/**
 * States one process may claim in a minute (R-90 B-3), whoever sends them: every claim writes to the session Valkey,
 * which BullMQ shares and never evicts, so a flood of sealed cookies must stop here. BOS_LOGIN_CLAIMS_PER_MINUTE
 * overrides it.
 */
export const LOGIN_CLAIMS_PER_MINUTE = 300;

/** The in-progress marker: this prefix plus the SHA-256 of the sign-in's binding, so a foreign twin is refused at once. */
const REDEEMING = 'redeeming:';
/**
 * Claims a state (R-90 B-1): `used:<state>` with `SET NX` for as long as the cookie entry lives, and in the same step
 * the in-progress marker, so a twin that finds `used` always finds the marker or the outcome too. Returns 1 when this
 * call claimed the state. A reply lost after the server ran it leaves the state claimed with no redeemer: the retry
 * is told it is a twin, waits TWIN_WAIT_MS for an outcome that never comes, and the callback sends the person to
 * sign in again.
 */
const CLAIM_SCRIPT = `if redis.call('SET', KEYS[1], '1', 'EX', ARGV[1], 'NX') then
  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
  return 1
end
return 0`;

/**
 * Twins of one state that may wait at once in this process. A double submit makes one; the cap keeps a flood of
 * repeats (each holding the right cookie, so from the real browser) from tying up the process for TWIN_WAIT_MS.
 */
const MAX_TWINS_PER_STATE = 3;
/** Longer than a callback takes; short enough that a callback that died frees its twins quickly. */
const REDEEM_MARKER_SECONDS = 45;
/** How long a finished callback's outcome waits for a twin that raced it. */
const OUTCOME_SECONDS = 60;
/**
 * How long a twin waits for the callback that claimed its state: longer than a slow but healthy winner (the token
 * request, the sign-in check, then /v1/me), and inside REDEEM_MARKER_SECONDS. Not every deadline: the token request
 * may take 30 s and each API call 15 s. A twin that gives up starts the login over; it never accepts the code.
 */
const TWIN_WAIT_MS = 40_000;
const TWIN_POLL_MS = 100;

/**
 * The outcome a finished callback leaves for its twins. `h` is the SHA-256 of the sign-in's binding (`PendingLogin.b`):
 * only a browser whose login cookie holds that entry may use it. `sealed` is the new session id, encrypted with a key
 * only that binding gives (the raw id never sits in Valkey, CR-13). No `location` means the sign-in itself failed.
 */
const OutcomeSchema = z.object({
  h: z.string().regex(/^[0-9a-f]{64}$/),
  signedIn: z.boolean(),
  location: z.string().optional(),
  sealed: z.string().optional(),
});

/**
 * Tolerated clock difference between ZITADEL and this server. A reused ZITADEL session was signed in before the
 * login began, usually long before, so this margin only absorbs clock drift.
 */
const AUTH_TIME_SKEW_SECONDS = 60;

/**
 * The callback was not presented by the browser that started the login: the LOGIN_COOKIE is missing, was not
 * sealed by this app, or holds no live entry for the state. Thrown before any token request or Valkey write.
 */
export class LoginBindingError extends Error {
  constructor() {
    super('oidc: login is not bound to this browser');
    this.name = 'LoginBindingError';
  }
}

/**
 * A `freshSignIn` login came back with an `auth_time` from before the login began: ZITADEL reused a session
 * instead of asking for the credentials. Its login UI honours `prompt=login`, but its server does not check it
 * when a session is linked to the request, so a session picked from the account list would get through.
 */
export class StaleSignInError extends Error {
  constructor() {
    super('oidc: prompt=login came back without a fresh sign-in');
    this.name = 'StaleSignInError';
  }
}

/**
 * A login that did not ask for a fresh sign-in came back with a sign-in older than the idle limit (or no auth_time),
 * or with a first factor that old (X-C06). Not a failure: the browser goes to `location`, which asks ZITADEL for the
 * password and comes back to the same page.
 */
export class IdleSignInError extends Error {
  constructor(readonly location: string) {
    super('oidc: the sign-in is older than the idle limit');
    this.name = 'IdleSignInError';
  }
}

/**
 * The sign-in check failed closed (X-C06, R-20): no ID token, a bad token, another user's ZITADEL session, no readable
 * first factor, ZITADEL refused, or the API call failed. The login is aborted; `reason` is logged, never shown.
 */
export class SignInRejectedError extends Error {
  constructor(readonly reason: string) {
    super('oidc: the sign-in check rejected the sign-in');
    this.name = 'SignInRejectedError';
  }
}

/**
 * The login store could not answer, too many twins of one state are already waiting, or this process has claimed
 * LOGIN_CLAIMS_PER_MINUTE states this minute. Not a miss: the caller answers with a retryable 503 and leaves its
 * session and recovery cookies alone.
 */
export class LoginRetryLaterError extends Error {
  constructor() {
    super('oidc: login store unavailable, retry');
    this.name = 'LoginRetryLaterError';
  }
}

/**
 * The state is missing or malformed, or another callback already claimed it (a twin, or a replay). Never exchange
 * the code. The caller asks awaitLoginOutcome what became of it.
 */
export class LoginStateExpiredError extends Error {
  constructor() {
    super('oidc: unknown, expired or already used state');
    this.name = 'LoginStateExpiredError';
  }
}

/** What the API's sign-in check answers (`checkSignIn` in each app's `lib/api.ts`). */
export interface SignInCheckResult {
  result: 'fresh' | 'stale' | 'rejected' | 'unknown';
  reason?: string | undefined;
}

/** The app's API error class (`ApiError` in each app's `lib/api.ts`): what a failed API call throws. */
export type ApiErrorClass = new (...args: never[]) => Error & { status: number; body?: unknown };

/** The API's tenancy-layer refusals: a caller with no role, not active, or of another tenant, refused before any route. */
const TENANCY_REFUSALS: ReadonlySet<unknown> = new Set(['no_permission', 'inactive_user']);

/**
 * A 403 `forbidden` with one of TENANCY_REFUSALS, in the API's error envelope (ErrorBodySchema): the same refusal
 * /v1/me gives a caller with no access.
 */
function isTenancyRefusal(err: unknown, apiError: ApiErrorClass): boolean {
  if (!(err instanceof apiError) || err.status !== 403) return false;
  const parsed = ErrorBodySchema.safeParse(err.body);
  return (
    parsed.success &&
    parsed.data.error.code === 'forbidden' &&
    TENANCY_REFUSALS.has(parsed.data.error.reason)
  );
}

/** The path that restarts the login with `prompt=login`, back to `returnTo` (already passed through safeReturnTo). */
function idleSignInLocation(returnTo: string): string {
  return `/auth/login?prompt=login&returnTo=${encodeURIComponent(returnTo)}`;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time check that `binding` hashes to `bindingHash`. Both sides are 32-byte digests. */
function bindingMatches(binding: string, bindingHash: string): boolean {
  const expected = Buffer.from(bindingHash, 'hex');
  const actual = sha256(binding);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** The largest `max_age` we pass on: one day. Anything else is dropped, like an unknown prompt. */
export const MAX_LOGIN_MAX_AGE = 86_400;

/** A whole number of seconds from 0 to MAX_LOGIN_MAX_AGE. */
export function isMaxAge(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_LOGIN_MAX_AGE
  );
}

/** Where the callback that claimed a state sent its browser. */
export interface LoginOutcome {
  /** ZITADEL signed this browser in (the callback sets SIGNED_IN_COOKIE). */
  signedIn: boolean;
  /** Where it redirected. Undefined: the sign-in failed, show the callback error. */
  location?: string;
  /** The session it created, if any. */
  sessionId?: string;
}

/** AES-256-GCM key for a sealed session id. An HMAC of the binding, so the stored SHA-256 of it does not give it. */
function outcomeKey(binding: string): Buffer {
  return createHmac('sha256', binding).update('bos login outcome v1').digest();
}

function sealSessionId(binding: string, state: string, sessionId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', outcomeKey(binding), iv);
  cipher.setAAD(Buffer.from(state, 'utf8'));
  const body = Buffer.concat([cipher.update(sessionId, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function unsealSessionId(binding: string, state: string, sealed: string): string | undefined {
  try {
    const buf = Buffer.from(sealed, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', outcomeKey(binding), buf.subarray(0, 12));
    decipher.setAAD(Buffer.from(state, 'utf8'));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

/** What both grants return, minus the `decryptedResponseType` brand, which differs between them. */
type TokenResponse = client.TokenEndpointResponse & client.TokenEndpointResponseHelpers;

function toTokens(response: TokenResponse): OidcTokens {
  const expiresIn = response.expiresIn();
  // Without an expiry we could not know when to refresh; fail closed rather than guess.
  if (expiresIn === undefined) throw new Error('oidc: token response has no expires_in');
  return {
    accessToken: response.access_token,
    ...(response.refresh_token !== undefined ? { refreshToken: response.refresh_token } : {}),
    ...(response.id_token !== undefined ? { idToken: response.id_token } : {}),
    accessExp: nowSeconds() + expiresIn,
  };
}

export interface OidcClientConfig {
  app: BffApp;
  /** The app's `cookieName(kind)` or `portalCookieName(kind)`. */
  cookieName: (kind: 'login' | 'signed_out' | 'signed_in') => string;
  env: () => BffEnv;
  /** The session store's `getRedis`: the claim marker and outcome of each callback live on the session Valkey. */
  redis: () => Redis;
  /** Where ZITADEL sends the browser after logout: the app's public URL with one trailing slash. */
  postLogoutRedirectUri: () => string;
  /**
   * X-C06's dev account switch (R-21): true only when the switch may be honoured. The staff app passes `devToolsEnabled`
   * (`apps/workspace/src/dev/enabled.ts`); the portal passes `() => false`. Called at login start and at redeem.
   */
  devAccountSwitch: () => boolean;
  /** The app's `checkSignIn` (X-C06): the API's check of when the first factor was last verified. */
  checkSignIn: (
    accessToken: string,
    idToken: string,
    notBefore: number,
  ) => Promise<SignInCheckResult>;
  /**
   * The app's `ApiError` class, so a tenancy refusal from `checkSignIn` is told apart from other failures. A function, read
   * only when a check fails (as the import was before the move), so a test that mocks the app's `api` module without it
   * still loads.
   */
  apiError: () => ApiErrorClass;
}

export interface BeginLoginOptions {
  loginHint?: string;
  prompt?: 'login' | 'none' | 'consent' | 'select_account';
  /**
   * OIDC `max_age` in seconds. Step-up (K7) sends 0 with `prompt=login`: the spec then obliges the
   * IdP to re-authenticate and to report `auth_time`, which the API checks (Founder approvals, sign-in method changes).
   */
  maxAge?: number;
  /**
   * The callback must see an `auth_time` from after this call (StaleSignInError otherwise). /auth/login sets it with
   * every `prompt=login`. The dev persona switcher sends `prompt=login` without it: its sessions carry no factor
   * check, so no `auth_time`.
   */
  freshSignIn?: boolean;
  /**
   * The LOGIN_COOKIE value this browser already holds. Its live entries are kept in the new cookie, so a second tab
   * that starts a sign-in does not orphan the first tab's (auth-login#6). Anything this app did not seal is ignored.
   */
  binding?: string;
  /** The dev persona switcher only. Honoured only when the app allows it (`devAccountSwitch`); skips the idle and password checks. */
  devAccountSwitch?: true;
  returnTo: string;
}

export interface CompletedLogin {
  tokens: OidcTokens;
  sub: string;
  returnTo: string;
  /** The API refused this caller any access, so the password check did not run (see redeem). */
  passwordCheckSkipped?: true;
}

export interface OidcClient {
  readonly OIDC_SCOPES: string;
  /**
   * The sealed pending sign-ins of this browser (login-cookie.ts). `__Host-` makes the browser insist on Secure,
   * Path=/ and no Domain. Set by /auth/login for LOGIN_STATE_TTL_SECONDS, read and cleared by the callback.
   */
  readonly LOGIN_COOKIE: string;
  /** Max-Age of LOGIN_COOKIE: the same 10 minutes as the stored state. */
  readonly LOGIN_COOKIE_MAX_AGE: number;
  /**
   * Set by /auth/logout when it could not end the ZITADEL session (no ID token to send as id_token_hint, because the
   * session record had idled out or Valkey was down, or discovery failed). ZITADEL then keeps its session, and the
   * next login in this browser would sign straight back in (R2-001). While the cookie is present /auth/login asks
   * ZITADEL for `prompt=login`, so the person must sign in again; a completed login clears it. It holds no secret.
   */
  readonly SIGNED_OUT_COOKIE: string;
  /** 30 days: longer than a ZITADEL browser session is kept, so the session cannot outlive the marker. */
  readonly SIGNED_OUT_COOKIE_MAX_AGE: number;
  /**
   * Set by the callback once ZITADEL has signed this browser in. From then on /auth/login always asks ZITADEL for
   * `prompt=login`, whichever link led there: the ZITADEL session outlives ours (24 h after a TOTP check, whatever
   * the login policy says), so after our session idles out (IDLE_SECONDS) or reaches its cap, a plain
   * login would sign the person straight back in without the password. It holds no secret.
   */
  readonly SIGNED_IN_COOKIE: string;
  /** Same 30 days as SIGNED_OUT_COOKIE, for the same reason: no ZITADEL session can outlive the marker. */
  readonly SIGNED_IN_COOKIE_MAX_AGE: number;
  readonly getOidcConfig: () => Promise<client.Configuration>;
  readonly __resetOidcForTests: () => void;
  readonly beginLogin: (o: BeginLoginOptions) => Promise<{ url: URL; binding: string }>;
  readonly completeLogin: (
    callbackUrl: URL,
    bindingCookie: string | undefined,
  ) => Promise<CompletedLogin>;
  readonly foreignIssuer: (callbackUrl: URL) => Promise<boolean>;
  readonly settleLogin: (state: string, binding: string, outcome: LoginOutcome) => Promise<void>;
  readonly awaitLoginOutcome: (
    state: string | null,
    bindingCookie: string | undefined,
    waitMs?: number,
  ) => Promise<LoginOutcome | null>;
  readonly refreshTokens: (refreshToken: string) => Promise<OidcTokens>;
  readonly endSessionUrl: (options?: { idTokenHint?: string }) => Promise<URL>;
  readonly idleSignInLocation: (returnTo: string) => string;
}

/** One app's sign-in client. The facade in each app passes its cookie names, env and app checks. */
export function createOidcClient(config: OidcClientConfig): OidcClient {
  const KEY_PREFIX = config.app === 'workspace' ? 'ws' : 'pt';
  const LOGIN_COOKIE = config.cookieName('login');
  const LOGIN_COOKIE_MAX_AGE = LOGIN_STATE_TTL_SECONDS;
  const SIGNED_OUT_COOKIE = config.cookieName('signed_out');
  const SIGNED_OUT_COOKIE_MAX_AGE = MARKER_COOKIE_MAX_AGE;
  const SIGNED_IN_COOKIE = config.cookieName('signed_in');
  const SIGNED_IN_COOKIE_MAX_AGE = SIGNED_OUT_COOKIE_MAX_AGE;

  /** What happened to a claimed state: the in-progress marker, then the outcome (see completeLogin). */
  const redeemKey = (state: string) => `${KEY_PREFIX}:oidc:redeem:${state}`;
  /** Set once a state is claimed, for as long as its cookie entry lives (R-90 B-1). */
  const usedKey = (state: string) => `${KEY_PREFIX}:oidc:used:${state}`;
  const waitingTwins = new Map<string, number>();
  const AAD = loginCookieAad(config.app);
  const claims = createLoginRateLimiter({ windowSeconds: 60, maxClients: 1 });

  /** The login cookie's key ring: the session key, as the session store builds it. */
  const loginKeyring = (): Keyring => {
    const env = config.env();
    return {
      currentId: env.SESSION_ENC_KEY_ID,
      keys: new Map([[env.SESSION_ENC_KEY_ID, Buffer.from(env.SESSION_ENC_KEY, 'base64')]]),
    };
  };

  /** The live entry for `state` in a login cookie value, if this app sealed one. */
  const pendingFor = (state: string, cookie: string | undefined): PendingLogin | undefined =>
    openLoginCookie(cookie, AAD, loginKeyring(), nowSeconds()).find((e) => e.state === state);

  // -------------------------------------------------------------------------------------------
  // Discovery
  // -------------------------------------------------------------------------------------------

  let configPromise: Promise<client.Configuration> | undefined;

  /**
   * Lazy, cached discovery. Concurrent first calls share one request. A failure is not cached,
   * so the next call retries (ZITADEL may simply not be up yet when the app boots).
   */
  function getOidcConfig(): Promise<client.Configuration> {
    if (!configPromise) {
      const pending = (async () => {
        const env = config.env();
        return client.discovery(
          new URL(env.OIDC_ISSUER),
          env.OIDC_CLIENT_ID,
          undefined,
          client.ClientSecretBasic(env.OIDC_CLIENT_SECRET),
        );
      })();
      configPromise = pending;
      void pending.catch(() => {
        if (configPromise === pending) configPromise = undefined;
      });
    }
    return configPromise;
  }

  /** Tests only: forget the cached discovery result and this process's claim count. */
  function __resetOidcForTests(): void {
    configPromise = undefined;
    claims.reset();
  }

  // -------------------------------------------------------------------------------------------
  // Login
  // -------------------------------------------------------------------------------------------

  /**
   * Starts a login: adds { state, codeVerifier, nonce, returnTo, reauthAfter, devAccountSwitch } to the sealed
   * LOGIN_COOKIE value and returns the authorization URL plus that value, which the caller sets as LOGIN_COOKIE
   * (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=LOGIN_COOKIE_MAX_AGE). Writes nothing to Valkey.
   *
   * Each entry also carries its own binding `b` (R-90 B-2), which survives resealing, so a twin holding a newer
   * cookie still matches its winner's outcome. Known limit: two tabs that start a sign-in within one round trip
   * each reseal the cookie they were sent, so the browser keeps only the last one; the other tab's callback is
   * refused (LoginBindingError) and that tab starts again. One cookie per state would remove it (a follow-up).
   */
  async function beginLogin(o: BeginLoginOptions): Promise<{ url: URL; binding: string }> {
    const env = config.env();
    const oidc = await getOidcConfig();

    const codeVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    const state = client.randomState();
    const nonce = client.randomNonce();
    // Sanitised again here so no caller can store an open redirect, even by mistake.
    const returnTo = safeReturnTo(o.returnTo);
    const now = nowSeconds();
    const existing = openLoginCookie(o.binding, AAD, loginKeyring(), now);
    const entry: PendingLogin = {
      state,
      b: randomBytes(LOGIN_BINDING_BYTES).toString('base64url'),
      codeVerifier,
      nonce,
      returnTo,
      ...(o.freshSignIn && { reauthAfter: now }),
      // Checked again when read (redeem): an entry from a dev build must not exempt anything in a production build.
      ...(o.devAccountSwitch === true && config.devAccountSwitch()
        ? { devAccountSwitch: true as const }
        : {}),
      exp: now + LOGIN_STATE_TTL_SECONDS,
    };
    const binding = sealLoginCookie(addPendingLogin(existing, entry), AAD, loginKeyring());

    const params: Record<string, string> = {
      response_type: 'code',
      redirect_uri: env.OIDC_REDIRECT_URI,
      scope: OIDC_SCOPES.replace('{aud}', env.OIDC_AUDIENCE),
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    };
    // These come from the query string at runtime, whatever the static type says.
    if (o.loginHint && o.loginHint.length <= MAX_LOGIN_HINT_LENGTH) params.login_hint = o.loginHint;
    if (o.prompt && PROMPTS.has(o.prompt)) params.prompt = o.prompt;
    if (isMaxAge(o.maxAge)) params.max_age = String(o.maxAge);

    return { url: client.buildAuthorizationUrl(oidc, params), binding };
  }

  /**
   * Finishes a login from the callback URL.
   *
   * The pending login comes from the sealed LOGIN_COOKIE (`bindingCookie`, the value from the request): without a
   * live entry for the state this throws LoginBindingError before any token request or Valkey write (CR-01). The
   * state is then claimed with `SET NX` on the session Valkey, so it works once: `used:<state>` lives as long as
   * the entry (R-90 B-1, CLAIM_SCRIPT), and a twin or replay gets LoginStateExpiredError. The claim also leaves an in-progress
   * marker that the caller replaces with the outcome (settleLogin); a failure here records one itself. One process
   * claims at most LOGIN_CLAIMS_PER_MINUTE states a minute (R-90 B-3). The code exchange then checks the PKCE
   * verifier, state and ID token nonce.
   */
  async function completeLogin(
    callbackUrl: URL,
    bindingCookie: string | undefined,
  ): Promise<CompletedLogin> {
    const env = config.env();
    // openid-client derives the `redirect_uri` it sends from this URL (minus the query), and the
    // token endpoint requires it to match the registered one exactly. The caller must therefore
    // pass OIDC_REDIRECT_URI plus the callback query (behind Caddy `req.url` has the internal
    // origin). Refuse anything else so a wiring mistake fails loudly instead of at ZITADEL.
    const expected = new URL(env.OIDC_REDIRECT_URI);
    if (callbackUrl.origin !== expected.origin || callbackUrl.pathname !== expected.pathname) {
      throw new Error('oidc: callback URL does not match OIDC_REDIRECT_URI');
    }

    const state = callbackUrl.searchParams.get('state');
    if (!state || !STATE_PATTERN.test(state)) throw new LoginStateExpiredError();

    // CR-01: only the browser that started this login holds its entry.
    const pending = pendingFor(state, bindingCookie);
    if (pending === undefined) throw new LoginBindingError();

    const limit = config.env().BOS_LOGIN_CLAIMS_PER_MINUTE ?? LOGIN_CLAIMS_PER_MINUTE;
    if (!claims.hit('*', limit).allowed) throw new LoginRetryLaterError();

    const bindingHash = sha256(pending.b).toString('hex');
    // Only our own errors: ioredis errors carry the command arguments.
    const redis = await whenReady(config.redis()).catch(() => {
      throw new LoginRetryLaterError();
    });
    // The entry may have expired while the client connected: never claim past it.
    const usedSeconds = pending.exp - nowSeconds();
    if (usedSeconds <= 0) throw new LoginBindingError();
    const claimed = await redis
      .eval(
        CLAIM_SCRIPT,
        2,
        usedKey(state),
        redeemKey(state),
        usedSeconds,
        REDEEMING + bindingHash,
        REDEEM_MARKER_SECONDS,
      )
      .catch(() => {
        throw new LoginRetryLaterError();
      });
    if (claimed !== 1) throw new LoginStateExpiredError();

    try {
      return await redeem(callbackUrl, state, pending);
    } catch (err) {
      // A twin of this callback shows the same failure instead of quietly signing in again over it. Best effort:
      // without the record the marker expires and a twin starts over, which still accepts nothing.
      await storeOutcome(state, {
        h: bindingHash,
        signedIn: false,
        // An idle sign-in is not a failure: its twin follows the same redirect to the password page.
        ...(err instanceof IdleSignInError && { location: err.location }),
      }).catch(() => undefined);
      throw err;
    }
  }

  async function redeem(
    callbackUrl: URL,
    state: string,
    pending: PendingLogin,
  ): Promise<CompletedLogin> {
    const oidc = await getOidcConfig();
    const response = await client.authorizationCodeGrant(oidc, callbackUrl, {
      pkceCodeVerifier: pending.codeVerifier,
      expectedState: state,
      expectedNonce: pending.nonce,
      idTokenExpected: true,
    });

    const claims = response.claims();
    const sub = claims?.sub;
    if (!sub) throw new Error('oidc: ID token has no subject');
    const returnTo = safeReturnTo(pending.returnTo);
    const tokens = toTokens(response);
    // Checked again here (see beginLogin): a record from a dev build exempts nothing in a production build.
    if (pending.devAccountSwitch === true && config.devAccountSwitch()) {
      return { tokens, sub, returnTo };
    }

    // X-C06. A fresh sign-in must come from after the login began; any other login from within the idle limit.
    const fresh = pending.reauthAfter !== undefined;
    const notBefore =
      pending.reauthAfter !== undefined
        ? pending.reauthAfter - AUTH_TIME_SKEW_SECONDS
        : nowSeconds() - IDLE_SECONDS - AUTH_TIME_SKEW_SECONDS;
    // A plain login goes back for the password; a fresh one that still is not fresh is an error, so it cannot loop.
    const refuse = (): Error =>
      fresh ? new StaleSignInError() : new IdleSignInError(idleSignInLocation(returnTo));
    const authTime = claims?.auth_time;
    // Before the API call: an obviously idle sign-in needs no network round trip.
    if (typeof authTime !== 'number' || authTime < notBefore) throw refuse();

    // A one-time code alone moves auth_time, so the API reads when the first factor itself was checked.
    if (tokens.idToken === undefined) throw new SignInRejectedError('no_id_token');
    let check: SignInCheckResult;
    try {
      check = await config.checkSignIn(tokens.accessToken, tokens.idToken, notBefore);
    } catch (err) {
      if (isTenancyRefusal(err, config.apiError())) {
        // X-C06 Q1 (lead ruling): /v1/me refuses this caller too, so the callback shows /no-access without a session.
        // The callback refuses the sign-in if /v1/me grants access after all.
        console.warn(JSON.stringify({ event: 'auth.password_check_skipped', reason: 'no_access' }));
        return { tokens, sub, returnTo, passwordCheckSkipped: true };
      }
      check = { result: 'rejected', reason: 'request_failed' };
    }
    if (check.result === 'stale') throw refuse();
    // R-20: fail closed.
    if (check.result === 'rejected') throw new SignInRejectedError(check.reason ?? 'none');
    if (check.result === 'unknown') {
      console.warn(
        JSON.stringify({ event: 'auth.password_check_unknown', reason: check.reason ?? 'none' }),
      );
    }
    return { tokens, sub, returnTo };
  }

  // -------------------------------------------------------------------------------------------
  // Raced and repeated callbacks
  // -------------------------------------------------------------------------------------------

  /**
   * The callback names an issuer (RFC 9207 `iss`) other than ours, or more than one, or names none although the
   * provider advertises `authorization_response_iss_parameter_supported`. A fresh code exchange already
   * refuses that inside openid-client; a callback that never reaches the exchange (state already used or missing)
   * must refuse it too, rather than finish like its twin or send a signed-in browser home.
   */
  async function foreignIssuer(callbackUrl: URL): Promise<boolean> {
    const named = callbackUrl.searchParams.getAll('iss');
    if (named.length > 1) return true;
    const metadata = (await getOidcConfig()).serverMetadata();
    // Same rule as a fresh exchange: a provider that promises `iss` must send it.
    if (named.length === 0) return metadata.authorization_response_iss_parameter_supported === true;
    return named[0] !== metadata.issuer;
  }

  async function storeOutcome(
    state: string,
    outcome: z.infer<typeof OutcomeSchema>,
  ): Promise<void> {
    const redis = await whenReady(config.redis());
    await redis.set(redeemKey(state), JSON.stringify(outcome), 'EX', OUTCOME_SECONDS);
  }

  /**
   * Records where the callback that won `state` (completeLogin returned) sent its browser, for a twin that raced it.
   * Call it on every exit after completeLogin, success or not. `binding` is the login cookie completeLogin accepted;
   * the outcome is bound to its entry's own binding, so any later cookie holding that entry finds it.
   */
  async function settleLogin(state: string, binding: string, outcome: LoginOutcome): Promise<void> {
    const pending = pendingFor(state, binding);
    if (pending === undefined) return;
    await storeOutcome(state, {
      h: sha256(pending.b).toString('hex'),
      signedIn: outcome.signedIn,
      ...(outcome.location !== undefined && { location: outcome.location }),
      ...(outcome.sessionId !== undefined && {
        sealed: sealSessionId(pending.b, state, outcome.sessionId),
      }),
    });
  }

  /**
   * For a callback whose state was already claimed (LoginStateExpiredError): waits while the claiming callback is
   * still running, then returns its outcome. Null when there is none to share: the state is missing, malformed,
   * unknown or long gone, the wait ran out, or the browser's login cookie holds no entry for it (a replay after the
   * login finished, or someone else's link; no Valkey read then). Throws LoginRetryLaterError when the store cannot answer or too many
   * twins of this state already wait.
   */
  async function awaitLoginOutcome(
    state: string | null,
    bindingCookie: string | undefined,
    waitMs: number = TWIN_WAIT_MS,
  ): Promise<LoginOutcome | null> {
    if (!state || !STATE_PATTERN.test(state)) return null;
    const pending = pendingFor(state, bindingCookie);
    if (pending === undefined) return null;
    // A store that cannot answer is not a miss: a miss would send the twin to session recovery, past a recorded
    // failure such as a refused stale sign-in.
    const read = async () => {
      try {
        return await (await whenReady(config.redis())).get(redeemKey(state));
      } catch {
        throw new LoginRetryLaterError();
      }
    };
    let raw = await read();
    if (raw?.startsWith(REDEEMING)) {
      // Refused before any wait: only the browser that started the login may wait for it.
      if (!bindingMatches(pending.b, raw.slice(REDEEMING.length))) return null;
      const waiting = waitingTwins.get(state) ?? 0;
      if (waiting >= MAX_TWINS_PER_STATE) throw new LoginRetryLaterError();
      waitingTwins.set(state, waiting + 1);
      try {
        const deadline = performance.now() + waitMs;
        while (raw?.startsWith(REDEEMING) && performance.now() < deadline) {
          await sleep(TWIN_POLL_MS);
          raw = await read();
        }
      } finally {
        const left = (waitingTwins.get(state) ?? 1) - 1;
        if (left > 0) waitingTwins.set(state, left);
        else waitingTwins.delete(state);
      }
    }
    if (raw === null || raw.startsWith(REDEEMING)) return null;

    let outcome: z.infer<typeof OutcomeSchema>;
    try {
      outcome = OutcomeSchema.parse(JSON.parse(raw));
    } catch {
      return null;
    }
    if (!bindingMatches(pending.b, outcome.h)) return null;
    const sessionId =
      outcome.sealed === undefined ? undefined : unsealSessionId(pending.b, state, outcome.sealed);
    // A seal that does not open is no outcome: never hand out a location without its session.
    if (outcome.sealed !== undefined && sessionId === undefined) return null;
    return {
      signedIn: outcome.signedIn,
      // Read back from Valkey: same-origin paths only, like every other redirect target.
      ...(outcome.location !== undefined && { location: safeReturnTo(outcome.location) }),
      ...(sessionId !== undefined && { sessionId }),
    };
  }

  /** Exchanges a refresh token. ZITADEL may rotate it; the new one, if sent, replaces the old. */
  async function refreshTokens(refreshToken: string): Promise<OidcTokens> {
    const oidc = await getOidcConfig();
    const response = await client.refreshTokenGrant(oidc, refreshToken);
    return toTokens(response);
  }

  /**
   * RP-initiated logout URL. `client_id` is always sent: ZITADEL ignores
   * `post_logout_redirect_uri` unless it can tie it to a client.
   *
   * Pass the user's ID token as `idTokenHint`: without it ZITADEL's end_session does not end the
   * user's ZITADEL session, and the next visit signs straight back in. The cost (CR-05a) is that
   * the token is in a browser redirect URL, so in history, proxy logs and Referer headers. That is
   * accepted, since the API refuses ID tokens as credentials. With no hint (the session record is
   * gone) the URL is still built, but the ZITADEL session may survive.
   */
  async function endSessionUrl(options: { idTokenHint?: string } = {}): Promise<URL> {
    const env = config.env();
    const oidc = await getOidcConfig();
    return client.buildEndSessionUrl(oidc, {
      // Without the hint ZITADEL's end_session does not end the user's ZITADEL session, and the
      // next visit signs straight back in. It does put the ID token in the redirect URL (history,
      // proxy logs, Referer; CR-05a): accepted, since the API refuses ID tokens as credentials.
      ...(options.idTokenHint !== undefined ? { id_token_hint: options.idTokenHint } : {}),
      client_id: env.OIDC_CLIENT_ID,
      post_logout_redirect_uri: config.postLogoutRedirectUri(),
    });
  }

  return {
    OIDC_SCOPES,
    LOGIN_COOKIE,
    LOGIN_COOKIE_MAX_AGE,
    SIGNED_OUT_COOKIE,
    SIGNED_OUT_COOKIE_MAX_AGE,
    SIGNED_IN_COOKIE,
    SIGNED_IN_COOKIE_MAX_AGE,
    getOidcConfig,
    __resetOidcForTests,
    beginLogin,
    completeLogin,
    foreignIssuer,
    settleLogin,
    awaitLoginOutcome,
    refreshTokens,
    endSessionUrl,
    idleSignInLocation,
  };
}
