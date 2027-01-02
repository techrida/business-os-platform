import 'server-only';

import {
  dropUnknownGrants,
  type MeResponse,
  MeResponseSchema,
  type ShellResponse,
  ShellResponseSchema,
  type SignInCheck,
  SignInCheckSchema,
} from '@bos/contracts';
import {
  emitActiveServiceFact,
  isValidRequestId,
  newRequestId,
  traceForRequest,
} from '@bos/activity-server';
import { headers as requestHeaders } from 'next/headers';

import { ApiError } from './api-error';
import { getEnv } from './env';
import type { Session } from './session';

export { ApiError };

type ApiSession = Pick<Session, 'accessToken'> & {
  diagBinding?: Session['diagBinding'];
  orgKind?: Session['orgKind'];
  partyId?: Session['partyId'];
};

/**
 * Server-to-server calls from the BFF to the API. `server-only` makes any import from a Client
 * Component a build error, because these helpers attach the user's access token.
 */

/**
 * Resolves `path` against API_INTERNAL_URL and refuses anything that lands on another origin.
 * Without this, an absolute URL or `//host` passed as `path` would send the bearer token there.
 */
function apiUrl(path: string): URL {
  const base = new URL(getEnv().API_INTERNAL_URL);
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new ApiError(0, 'api path must be a relative path starting with a single /');
  }
  const url = new URL(path, base);
  if (url.origin !== base.origin) throw new ApiError(0, 'api path resolved to another origin');
  return url;
}

/** A web-to-API call gets this long unless the caller passes its own signal. */
export const API_TIMEOUT_MS = 15_000;

/** What the browser's own request told the BFF, as Caddy passed it on. Empty outside a request. */
async function incomingContext(): Promise<{
  requestId?: string;
  forwardedFor?: string;
  userAgent?: string;
}> {
  let incoming: Headers;
  try {
    incoming = await requestHeaders();
  } catch {
    // Outside a request scope (a script, a test): there is no browser request to describe.
    return {};
  }
  const requestId = incoming.get('x-request-id');
  const forwardedFor = incoming.get('x-forwarded-for');
  const userAgent = incoming.get('user-agent');
  return {
    // The API's correlation id rule, so a reused id is never refused or replaced there.
    ...(isValidRequestId(requestId) ? { requestId } : {}),
    ...(forwardedFor ? { forwardedFor } : {}),
    ...(userAgent ? { userAgent } : {}),
  };
}

function durationSince(startedAt: number): number {
  const elapsed = Date.now() - startedAt;
  if (!Number.isFinite(elapsed) || elapsed <= 0) return 0;
  return Math.min(Math.trunc(elapsed), 86_400_000);
}

/**
 * Emits a minimal, identifier-only service fact for an API call when the session's diagnostic
 * binding has opted in. Never includes the URL, path, query, token, request body or raw error.
 */
function recordApiFact(
  session: ApiSession | undefined,
  input: {
    requestId: string;
    traceId: string;
    spanId: string;
    stage: 'response' | 'timeout' | 'failed' | 'aborted';
    result: 'success' | 'failure' | 'unknown';
    durationMs: number;
    detail: Record<string, string | number | boolean | null>;
  },
): void {
  const binding = session?.diagBinding;
  if (!binding || binding.optIn !== true) return;
  try {
    emitActiveServiceFact({
      occurredAtMs: Date.now(),
      scoped: true,
      tenantId: binding.tenantId,
      organizationId: binding.organizationId,
      actorId: binding.userId,
      ...(session?.orgKind ? { orgKind: session.orgKind } : {}),
      ...(session?.partyId ? { partyId: session.partyId } : {}),
      requestId: input.requestId,
      traceId: input.traceId,
      spanId: input.spanId,
      optIn: true,
      kind: 'request',
      stage: input.stage,
      result: input.result,
      durationMs: input.durationMs,
      detail: input.detail,
    });
  } catch {
    // Diagnostics must never alter or delay a business call.
  }
}

/**
 * What a read that outlasted its deadline looks like to the callers: the same 503 `db_busy` refusal
 * the API sends when it is overloaded, so the existing "busy, try again" handling shows it. Only for
 * reads: a read can always be repeated.
 */
function timeoutAsBusy(requestId: string): ApiError {
  return new ApiError(503, `API did not answer within ${API_TIMEOUT_MS / 1000} s`, {
    error: {
      code: 'db_busy',
      message: 'The platform is busy. Try again in a moment.',
      correlationId: requestId,
      details: { retryAfterSeconds: 1 },
    },
  });
}

/**
 * A write that outlasted its deadline may still have been committed, so it must not claim the safe
 * "nothing happened, retry" meaning of `db_busy`. A 504 with its own code reads as a gateway failure.
 */
function timeoutOfWrite(requestId: string): ApiError {
  return new ApiError(504, `API did not answer within ${API_TIMEOUT_MS / 1000} s`, {
    error: {
      code: 'api_timeout',
      message: 'The platform did not answer in time. The change may or may not have been saved.',
      correlationId: requestId,
    },
  });
}

/**
 * Only a call with no body, or a small in-memory one, gets the default deadline. A file moving in
 * either direction can take longer than 15 s on a slow link, and the deadline would cut it off.
 */
function getsDefaultDeadline(init: RequestInit | undefined): boolean {
  const body = init?.body;
  return (
    body === undefined ||
    body === null ||
    typeof body === 'string' ||
    body instanceof URLSearchParams
  );
}

/** Async so a bad path rejects the promise instead of throwing synchronously at the call site. */
async function authedFetch(
  session: ApiSession,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const url = apiUrl(path);
  const headers = new Headers(init?.headers);
  headers.set('authorization', `Bearer ${session.accessToken}`);
  const incoming = await incomingContext();
  // One id per browser request, so the web log, the API log and the audit row line up. A UUID fits
  // the API's `^[A-Za-z0-9-]{8,64}$` correlation id rule. Without an incoming id, a fresh one.
  const requestId = incoming.requestId ?? newRequestId();
  headers.set('x-request-id', requestId);
  // One trace per incoming request, one child span per call/attempt. Override any caller-supplied
  // trace context so an untrusted value is never forwarded internally.
  const trace = traceForRequest(requestId);
  headers.set('traceparent', trace.traceparent);
  headers.delete('tracestate');
  // The API trusts one proxy hop (this one), so it reads the address as the last entry of this header.
  // Set or dropped here, never passed through from the caller's `init`, which could forge it.
  headers.delete('x-forwarded-for');
  headers.delete('user-agent');
  if (incoming.forwardedFor !== undefined) headers.set('x-forwarded-for', incoming.forwardedFor);
  if (incoming.userAgent !== undefined) headers.set('user-agent', incoming.userAgent);
  // The deadline is for the wait until the API starts answering. It stops once the response headers
  // arrive, so a long body (a file download) is never cut off by it.
  const deadline =
    init?.signal === undefined && getsDefaultDeadline(init) ? new AbortController() : undefined;
  const timer =
    deadline === undefined
      ? undefined
      : setTimeout(() => {
          deadline.abort(new DOMException('The API did not answer in time.', 'TimeoutError'));
        }, API_TIMEOUT_MS);
  const signal = init?.signal ?? deadline?.signal;
  const method = (init?.method ?? 'GET').toUpperCase();
  const startedAt = Date.now();
  try {
    // Responses are per user: never let Next's data cache keep or share them.
    const res = await fetch(url, {
      ...init,
      headers,
      ...(signal ? { signal } : {}),
      cache: 'no-store',
    });
    recordApiFact(session, {
      requestId,
      traceId: trace.traceId,
      spanId: trace.spanId,
      stage: 'response',
      result: res.ok ? 'success' : 'failure',
      durationMs: durationSince(startedAt),
      detail: {
        method,
        status: res.status,
      },
    });
    return res;
  } catch (err) {
    if (deadline?.signal.aborted && err instanceof Error && err.name === 'TimeoutError') {
      recordApiFact(session, {
        requestId,
        traceId: trace.traceId,
        spanId: trace.spanId,
        stage: 'timeout',
        result: 'failure',
        durationMs: durationSince(startedAt),
        detail: { method, reason: 'api_timeout' },
      });
      throw method === 'GET' || method === 'HEAD'
        ? timeoutAsBusy(requestId)
        : timeoutOfWrite(requestId);
    }
    if (init?.signal?.aborted === true || (err instanceof Error && err.name === 'AbortError')) {
      recordApiFact(session, {
        requestId,
        traceId: trace.traceId,
        spanId: trace.spanId,
        stage: 'aborted',
        result: 'unknown',
        durationMs: durationSince(startedAt),
        detail: { method, reason: 'caller_aborted' },
      });
      throw err;
    }
    recordApiFact(session, {
      requestId,
      traceId: trace.traceId,
      spanId: trace.spanId,
      stage: 'failed',
      result: 'failure',
      durationMs: durationSince(startedAt),
      detail: {
        method,
        reason: 'network_error',
      },
    });
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Calls the API as the session's user. Errors never include the token. */
export function apiFetch(session: ApiSession, path: string, init?: RequestInit): Promise<Response> {
  return authedFetch(session, path, init);
}

export async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** `GET /v1/me`, validated against the shared contract. Throws `ApiError` on any mismatch. */
export async function getMe(session: ApiSession): Promise<MeResponse> {
  const res = await authedFetch(session, '/v1/me', { method: 'GET' });
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `GET /v1/me failed with ${res.status}`, body);
  // A newer API may send a permission or scope this build has no name for: drop those rows, warn, keep signing in.
  // A malformed row (null, {}, a non-string permission or scope) is kept, so the parse below fails with a 502.
  const { body: known, dropped } = dropUnknownGrants(body);
  if (dropped.length > 0) {
    console.warn(JSON.stringify({ event: 'me.unknown_grants_dropped', dropped }));
  }
  const parsed = MeResponseSchema.safeParse(known);
  if (!parsed.success) {
    // 502: the upstream answered, but not with the shape we agreed on.
    throw new ApiError(502, 'GET /v1/me returned an invalid body', parsed.error.issues);
  }
  return parsed.data;
}

/** `GET /v1/shell`, validated against the shared contract. Throws `ApiError` on any mismatch. */
export async function getShell(session: ApiSession): Promise<ShellResponse> {
  const res = await authedFetch(session, '/v1/shell', { method: 'GET' });
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `GET /v1/shell failed with ${res.status}`, body);
  // The same rule as `getMe`: a grant this build has no name for is dropped with a warning, not a failed read.
  let known = body;
  if (typeof body === 'object' && body !== null && 'me' in body) {
    const { body: me, dropped } = dropUnknownGrants(body.me);
    if (dropped.length > 0) {
      console.warn(JSON.stringify({ event: 'me.unknown_grants_dropped', dropped }));
    }
    known = { ...body, me };
  }
  const parsed = ShellResponseSchema.safeParse(known);
  if (!parsed.success) {
    throw new ApiError(502, 'GET /v1/shell returned an invalid body', parsed.error.issues);
  }
  return parsed.data;
}

/**
 * `POST /v1/me/security/sign-in-check` during the OIDC callback, before any session exists (X-C06). Throws ApiError
 * on a refusal or a body that breaks the contract; the caller treats every throw as a rejection (R-20).
 */
export async function checkSignIn(
  accessToken: string,
  idToken: string,
  notBefore: number,
): Promise<SignInCheck> {
  const res = await authedFetch({ accessToken }, '/v1/me/security/sign-in-check', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bos-id-token': idToken },
    body: JSON.stringify({ notBefore }),
  });
  const body = await readBody(res);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      `POST /v1/me/security/sign-in-check failed with ${res.status}`,
      body,
    );
  }
  const parsed = SignInCheckSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, 'POST /v1/me/security/sign-in-check returned an invalid body');
  }
  return parsed.data;
}
