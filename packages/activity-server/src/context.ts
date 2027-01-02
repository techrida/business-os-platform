import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';

/** Header names used between Caddy, the BFFs and the API for server correlation. */
export const REQUEST_ID_HEADER = 'x-request-id';
export const TRACEPARENT_HEADER = 'traceparent';
export const TRACESTATE_HEADER = 'tracestate';
export const SERVER_TIMING_HEADER = 'server-timing';

/** The API's correlation-id rule: a bounded, printable, single-token value. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
/** W3C traceparent v00: version-traceid-parentid-flags, all lower-case hex. */
export const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_SPAN_ID = '0'.repeat(16);

export interface TraceparentParts {
  traceId: string;
  spanId: string;
  flags: string;
}

export interface RequestCorrelation {
  requestId: string;
  traceId: string;
  spanId: string;
  traceparent: string;
}

export function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value);
}

/** Reuses an edge/caller id only when it matches the shared rule; otherwise mints a fresh UUID. */
export function normalizeRequestId(incoming: unknown): string {
  return isValidRequestId(incoming) ? incoming : randomUUID();
}

export function newRequestId(): string {
  return randomUUID();
}

function randomNonZeroHex(byteLength: number): string {
  const bytes = randomBytes(byteLength);
  if (bytes.every((byte) => byte === 0)) bytes[bytes.length - 1] = 1;
  return bytes.toString('hex');
}

export function newTraceId(): string {
  return randomNonZeroHex(16);
}

export function newSpanId(): string {
  return randomNonZeroHex(8);
}

export function parseTraceparent(value: unknown): TraceparentParts | null {
  if (typeof value !== 'string') return null;
  const match = TRACEPARENT_PATTERN.exec(value.trim());
  if (!match) return null;
  const traceId = match[1];
  const spanId = match[2];
  const flags = match[3];
  if (!traceId || !spanId || !flags) return null;
  if (traceId === ZERO_TRACE_ID || spanId === ZERO_SPAN_ID) return null;
  return { traceId, spanId, flags };
}

export function isValidTraceparent(value: unknown): boolean {
  return parseTraceparent(value) !== null;
}

export function formatTraceparent(traceId: string, spanId: string, flags = '01'): string {
  return `00-${traceId}-${spanId}-${flags}`;
}

/** Creates a new root trace, or a child of `parent` when it is a valid traceparent. */
export function createTrace(parent?: unknown): RequestCorrelation {
  const parsed = parseTraceparent(parent);
  const traceId = parsed?.traceId ?? newTraceId();
  const spanId = newSpanId();
  return {
    requestId: newRequestId(),
    traceId,
    spanId,
    traceparent: formatTraceparent(traceId, spanId),
  };
}

/** Starts a child span for an outbound call under `traceId` (or a fresh trace). */
export function childTrace(traceId: string): {
  traceId: string;
  spanId: string;
  traceparent: string;
} {
  const safeTraceId =
    /^[0-9a-f]{32}$/.test(traceId) && traceId !== ZERO_TRACE_ID ? traceId : newTraceId();
  const spanId = newSpanId();
  return {
    traceId: safeTraceId,
    spanId,
    traceparent: formatTraceparent(safeTraceId, spanId),
  };
}

/**
 * One trace per incoming BFF request id, with a fresh child span per outbound call/attempt.
 * Bounded (512 entries) and TTL-limited so long-lived server processes do not accumulate memory.
 */
const traceByRequest = new Map<string, { traceId: string; expiresAtMs: number }>();
const TRACE_BY_REQUEST_MAX = 512;
const TRACE_BY_REQUEST_TTL_MS = 60_000;

export function traceForRequest(
  incomingRequestId?: unknown,
  nowMs = Date.now(),
): RequestCorrelation {
  const requestId = normalizeRequestId(incomingRequestId);
  if (traceByRequest.size >= TRACE_BY_REQUEST_MAX) {
    for (const [key, value] of traceByRequest) {
      if (value.expiresAtMs <= nowMs || traceByRequest.size >= TRACE_BY_REQUEST_MAX) {
        traceByRequest.delete(key);
      }
      if (traceByRequest.size < TRACE_BY_REQUEST_MAX) break;
    }
  }
  const existing = traceByRequest.get(requestId);
  let traceId: string;
  if (existing && existing.expiresAtMs > nowMs) {
    traceId = existing.traceId;
  } else {
    traceId = newTraceId();
    traceByRequest.set(requestId, { traceId, expiresAtMs: nowMs + TRACE_BY_REQUEST_TTL_MS });
  }
  const spanId = newSpanId();
  return {
    requestId,
    traceId,
    spanId,
    traceparent: formatTraceparent(traceId, spanId),
  };
}

const storage = new AsyncLocalStorage<RequestCorrelation>();

/** Runs `fn` inside a trusted server correlation context (validated parity, new trace on untrusted ingress). */
export function runWithRequestContext<T>(
  input: { requestId?: unknown; traceparent?: unknown } | string | undefined,
  fn: () => T,
): T {
  const rawRequestId = typeof input === 'string' ? input : input?.requestId;
  const requestId = normalizeRequestId(rawRequestId);
  const parsedParent =
    typeof input === 'object' && input !== null ? parseTraceparent(input.traceparent) : null;
  const traceId = parsedParent?.traceId ?? newTraceId();
  const spanId = newSpanId();
  const context: RequestCorrelation = {
    requestId,
    traceId,
    spanId,
    traceparent: formatTraceparent(traceId, spanId),
  };
  return storage.run(context, fn);
}

export function getRequestContext(): RequestCorrelation | undefined {
  return storage.getStore();
}

export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

export function currentTraceparent(): string | undefined {
  return storage.getStore()?.traceparent;
}

/** A child span under the current request trace, or a fresh trace outside one. */
export function childTraceContext(): RequestCorrelation {
  const current = storage.getStore();
  if (!current) {
    const requestId = newRequestId();
    const traceId = newTraceId();
    const spanId = newSpanId();
    return {
      requestId,
      traceId,
      spanId,
      traceparent: formatTraceparent(traceId, spanId),
    };
  }
  const spanId = newSpanId();
  return {
    requestId: current.requestId,
    traceId: current.traceId,
    spanId,
    traceparent: formatTraceparent(current.traceId, spanId),
  };
}

/**
 * Controlled opaque Server-Timing value: only the validated request id, never timing data from
 * user input, a Next-Action id or a raw error string.
 */
export function formatServerTiming(requestId: unknown): string {
  return `req;desc="${normalizeRequestId(requestId)}"`;
}

/** Extracts the opaque request id from a `req;desc="<uuid>"` Server-Timing value. */
export function parseServerTiming(header: string | null | undefined): string | null {
  if (typeof header !== 'string' || header.length === 0 || header.length > 1024) return null;
  for (const part of header.split(',')) {
    const trimmed = part.trim();
    if (!/^req(?:;|$)/i.test(trimmed)) continue;
    const quoted = /(?:^|;)\s*desc="([^"]*)"/i.exec(trimmed);
    if (quoted?.[1] && isValidRequestId(quoted[1])) return quoted[1];
    const bare = /(?:^|;)\s*desc=([^;]+)/i.exec(trimmed);
    if (bare?.[1] && isValidRequestId(bare[1].trim())) return bare[1].trim();
  }
  return null;
}

/** Tests only: clear the bounded request-trace cache. */
export function __resetTraceCacheForTests(): void {
  traceByRequest.clear();
}
