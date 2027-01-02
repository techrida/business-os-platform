import 'server-only';

import {
  type AcceptQuotationBody,
  CUSTOMER_VISIBLE_STATUSES,
  type CustomerQuotationView,
  CustomerQuotationViewSchema,
  dropUnknownGrants,
  type MeResponse,
  MeResponseSchema,
  type PortalDisplay,
  PortalDisplaySchema,
  type PortalQuotationListItem,
  PortalQuotationListItemSchema,
  type RejectQuotationBody,
  type SignedLinkDto,
  SignedLinkDtoSchema,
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
import { cache } from 'react';
import { z } from 'zod';

import { call, readBody, seg } from './api-call';
import { getEnv } from './env';
import type { Session } from './session';

export { call, callWithResponse, parseTotalCount, readBody, seg } from './api-call';

type ApiSession = Pick<Session, 'accessToken'> & {
  diagBinding?: Session['diagBinding'];
  orgKind?: Session['orgKind'];
  partyId?: Session['partyId'];
};

// The request bodies live in @bos/contracts. Re-exported so the portal's actions and tests keep
// importing them from here.
export { AcceptQuotationBodySchema, RejectQuotationBodySchema } from '@bos/contracts';

/**
 * Server-to-server calls from the portal BFF to the API. Copied from apps/workspace (dedupe later).
 * `server-only` makes any import from a Client Component a build error, because these helpers
 * attach the user's access token.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly body?: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (body !== undefined) this.body = body;
  }
}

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

const readMe = cache(async (accessToken: string): Promise<MeResponse> => {
  const res = await authedFetch({ accessToken }, '/v1/me', { method: 'GET' });
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `GET /v1/me failed with ${res.status}`, body);
  // A newer API may send a permission or scope this build has no name for: drop those rows, warn, keep signing in.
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
});

/**
 * `GET /v1/me`, validated against the contract above. Throws `ApiError` on any mismatch. Read once per server request:
 * the layout and the page share one call. React's `cache` lives for one request only and is keyed on the token, so it
 * never answers one person or session with another's body.
 */
export function getMe(session: ApiSession): Promise<MeResponse> {
  return readMe(session.accessToken);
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

// ---------------------------------------------------------------------------------------------
// Customer quotations (PT2)
// ---------------------------------------------------------------------------------------------

const UploadStartSchema = z.object({
  documentId: z.guid(),
  versionId: z.guid(),
  uploadPath: z.string(),
});

/**
 * Two-step portal document upload: announce via POST, check `uploadPath` against a strict allow-list
 * pattern before sending the bearer token, then stream raw bytes via PUT.
 */
export async function uploadPortalDocument(
  session: ApiSession,
  opts: {
    announcePath: string;
    uploadPathPattern: RegExp;
    unexpectedPathMessage: string;
    uploadFailedMessage: (status: number) => string;
    file: { filename: string; mime: string; size: number; body: ReadableStream<Uint8Array> };
  },
): Promise<string> {
  const started = await call(session, opts.announcePath, UploadStartSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      filename: opts.file.filename,
      declaredMime: opts.file.mime,
      sizeBytes: opts.file.size,
    }),
  });
  if (!opts.uploadPathPattern.test(started.uploadPath)) {
    throw new ApiError(502, opts.unexpectedPathMessage);
  }
  const res = await apiFetch(session, started.uploadPath, {
    method: 'PUT',
    headers: { 'content-type': opts.file.mime, 'content-length': String(opts.file.size) },
    body: opts.file.body,
    // Node's fetch needs this to stream a request body.
    duplex: 'half',
  } as RequestInit);
  if (!res.ok) {
    throw new ApiError(res.status, opts.uploadFailedMessage(res.status), await readBody(res));
  }
  return started.documentId;
}

/** `GET /v1/portal/display`: how the company writes numbers and dates. Any portal caller may read it. */
export function fetchPortalDisplay(session: ApiSession): Promise<PortalDisplay> {
  return call(session, '/v1/portal/display', PortalDisplaySchema);
}

/** `GET /v1/portal/quotations`: the customer's own quotations, customer-visible states only. */
export function listPortalQuotations(session: ApiSession): Promise<PortalQuotationListItem[]> {
  return call(session, '/v1/portal/quotations', z.array(PortalQuotationListItemSchema));
}

/** `GET /v1/portal/quotations/:id`. The API answers 404 for a foreign, draft or unknown id. */
export function getPortalQuotation(
  session: ApiSession,
  id: string,
): Promise<CustomerQuotationView> {
  // A body in a state the customer may not see is answered as "not found", never as a 502: an
  // error page would tell the customer that something exists behind the id.
  const NotVisible = z
    .looseObject({ status: z.string() })
    .refine((b) => !(CUSTOMER_VISIBLE_STATUSES as readonly string[]).includes(b.status));
  const VisibleView = z.unknown().transform((body, ctx) => {
    if (NotVisible.safeParse(body).success) {
      throw new ApiError(404, `GET /v1/portal/quotations/:id returned a non-visible status`);
    }
    const parsed = CustomerQuotationViewSchema.safeParse(body);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, code: 'custom' });
      return z.NEVER;
    }
    return parsed.data;
  });
  return call(session, `/v1/portal/quotations/${seg(id)}`, VisibleView);
}

/** `GET /v1/portal/quotations/:id/document`: a short-lived signed link to the frozen PDF. */
export function getPortalQuotationLink(session: ApiSession, id: string): Promise<SignedLinkDto> {
  return call(session, `/v1/portal/quotations/${seg(id)}/document`, SignedLinkDtoSchema);
}

const SIGNED_PATH = /^\/v1\/files\/[A-Za-z0-9._~-]+$/;

/**
 * Fetches the bytes behind a signed link. The link is a relative `/v1/files/<token>` path on the
 * API origin, and the portal has no public API URL (its CSP is `connect-src 'self'`), so the BFF
 * fetches it over the internal URL and the route streams it on. Anything else is refused unfetched.
 */
export async function openSignedFile(session: ApiSession, link: SignedLinkDto): Promise<Response> {
  if (!SIGNED_PATH.test(link.url)) {
    throw new ApiError(502, 'The API returned a download link in an unexpected form');
  }
  const res = await authedFetch(session, link.url, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, `GET /v1/files failed with ${res.status}`, await readBody(res));
  }
  return res;
}

/**
 * Sends a customer decision. The key is required, so a missing one is a compile error: a retry
 * after a timeout must reuse it so the decision cannot apply twice. Any 2xx is success and its
 * body is not read; the page reloads the view afterwards.
 */
async function decide(
  session: ApiSession,
  path: string,
  body: AcceptQuotationBody | RejectQuotationBody,
  idempotencyKey: string,
): Promise<void> {
  const res = await authedFetch(session, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new ApiError(res.status, `POST ${path} failed with ${res.status}`, await readBody(res));
  }
}

export function acceptPortalQuotation(
  session: ApiSession,
  id: string,
  body: AcceptQuotationBody,
  idempotencyKey: string,
): Promise<void> {
  return decide(session, `/v1/portal/quotations/${seg(id)}/accept`, body, idempotencyKey);
}

export function rejectPortalQuotation(
  session: ApiSession,
  id: string,
  body: RejectQuotationBody,
  idempotencyKey: string,
): Promise<void> {
  return decide(session, `/v1/portal/quotations/${seg(id)}/reject`, body, idempotencyKey);
}
