import {
  ACTIVITY_KINDS,
  ACTIVITY_SAFE_BUSINESS_FIELDS,
  ACTIVITY_SOURCES,
  ACTIVITY_STAGES_BY_KIND,
  ACTIVITY_SURFACES,
  type ActivityKind,
  type ActivityMode,
  type ActivitySource,
  type ActivitySurface,
} from '@bos/contracts/constants';

import type { ActivityEventDraft, ActivityPolicyState } from './types.js';

export const REDACTED_MARKER = '[REDACTED-SECRET]' as const;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /-----BEGIN\s+[A-Z0-9\s-]*PRIVATE\s+KEY-----/i,
  /\b(?:sk|pk|ghp|gho|ghs|glpat|xox[baprs])[-_][A-Za-z0-9_-]{12,}/,
  /\b[A-Za-z0-9+/=_-]{48,}\b/,
];

const SECRET_KEY_RE =
  /(?:pass(?:word|wd|phrase)?|secret|token|authorization|cookie|set-cookie|credential|api[-_]?key|private[-_]?key|step[-_]?up|id[-_]?token|refresh[-_]?token|access[-_]?token|csrf|session[-_]?id)$/i;

const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SAFE_KINDS: ReadonlySet<string> = new Set(ACTIVITY_KINDS);
const SAFE_SOURCES: ReadonlySet<string> = new Set(ACTIVITY_SOURCES);
const SAFE_SURFACES: ReadonlySet<string> = new Set(ACTIVITY_SURFACES);
const SAFE_MODES: ReadonlySet<string> = new Set(['off', 'structured', 'synthetic']);
const SAFE_BUSINESS_FIELDS: ReadonlySet<string> = new Set(ACTIVITY_SAFE_BUSINESS_FIELDS);

/**
 * Detail keys permitted in browser events. Only these keys survive queueing; unknown keys are
 * stripped. Business field keys come from the shared contract allowlist; the rest are finite
 * codes, flags, counts or validated internal references.
 */
export const SAFE_DETAIL_KEYS: ReadonlySet<string> = new Set([
  ...ACTIVITY_SAFE_BUSINESS_FIELDS,
  'classification',
  'code',
  'field',
  'form.field',
  'form.errorCode',
  'rule',
  'choice',
  'count',
  'index',
  'before',
  'after',
  'changed',
  'cleared',
  'dirty',
  'duplicate',
  'lineno',
  'colno',
  'family',
  'size',
  'bucket',
  'status',
  'outcome',
  'reason',
  'method',
  'operation',
  'retry',
  'scan',
  'trigger',
  'search',
  'record',
  'visible',
]);

const TEXT_BUSINESS_KEYS: ReadonlySet<string> = new Set([
  'lead.title',
  'lead.companyName',
  'opportunity.title',
  'project.name',
  'quotation.number',
  'invoice.number',
  'rfq.number',
  'receipt.number',
  'delivery.number',
  'form.field',
]);

export function containsSecret(value: string): boolean {
  return SECRET_VALUE_PATTERNS.some((re) => re.test(value));
}

/** Replaces secret-shaped strings with a fixed marker; non-secrets pass unchanged. */
export function scrubString(value: string): { value: string; scrubbed: boolean } {
  if (!containsSecret(value)) return { value, scrubbed: false };
  return { value: REDACTED_MARKER, scrubbed: true };
}

export function isUuidV4(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4_RE.test(value);
}

/** A bounded ASCII code with no secret shape. */
export function safeCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (containsSecret(value)) return null;
  return CODE_RE.test(value) ? value : null;
}

export function safeSource(value: unknown): ActivitySource | null {
  return typeof value === 'string' && SAFE_SOURCES.has(value)
    ? (value as ActivitySource)
    : null;
}

export function safeSurface(value: unknown): ActivitySurface | null {
  return typeof value === 'string' && SAFE_SURFACES.has(value)
    ? (value as ActivitySurface)
    : null;
}

export function safeMode(value: unknown): ActivityMode | null {
  return typeof value === 'string' && SAFE_MODES.has(value) ? (value as ActivityMode) : null;
}

function utf8Bytes(str: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).byteLength;
  return str.length;
}

export interface SanitizeResult<T> {
  value: T;
  scrubbed: number;
  dropped: number;
}

function sanitizeDetailValue(
  key: string,
  value: unknown,
): { value: string | number | boolean | null; scrubbed: number; dropped: number } | null {
  let scrubbed = 0;
  let dropped = 0;
  if (value === null) return { value: null, scrubbed, dropped };
  if (typeof value === 'boolean') return { value, scrubbed, dropped };
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
      return { value: null, scrubbed, dropped: dropped + 1 };
    }
    return { value, scrubbed, dropped };
  }
  if (typeof value === 'string') {
    if (containsSecret(value)) {
      scrubbed += 1;
      return { value: null, scrubbed, dropped: dropped + 1 };
    }
    const limit = TEXT_BUSINESS_KEYS.has(key) || SAFE_BUSINESS_FIELDS.has(key) ? 256 : 64;
    if (value.length === 0 || value.length > limit) {
      return { value: null, scrubbed, dropped: dropped + 1 };
    }
    if (SAFE_BUSINESS_FIELDS.has(key) && TEXT_BUSINESS_KEYS.has(key)) {
      if (/[\u0000-\u001f\u007f]/.test(value)) return { value: null, scrubbed, dropped: dropped + 1 };
      return { value, scrubbed, dropped };
    }
    if (key === 'record') {
      if (!isUuidV4(value)) return { value: null, scrubbed, dropped: dropped + 1 };
      return { value, scrubbed, dropped };
    }
    if (!CODE_RE.test(value)) return { value: null, scrubbed, dropped: dropped + 1 };
    return { value, scrubbed, dropped };
  }
  return { value: null, scrubbed, dropped: dropped + 1 };
}

export interface SanitizedDetail {
  detail: Record<string, string | number | boolean | null>;
  scrubbed: number;
  dropped: number;
}

/** Allowlists detail keys and values; strips secret-shaped values before queueing. */
export function sanitizeDetail(input: unknown): SanitizedDetail {
  const detail: Record<string, string | number | boolean | null> = {};
  let scrubbed = 0;
  let dropped = 0;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { detail, scrubbed, dropped };
  }
  const entries = Object.entries(input as Record<string, unknown>);
  for (const [key, value] of entries.slice(0, 32)) {
    if (SECRET_KEY_RE.test(key)) {
      scrubbed += 1;
      dropped += 1;
      continue;
    }
    if (!SAFE_DETAIL_KEYS.has(key) || !/^[a-zA-Z0-9._-]{1,64}$/.test(key)) {
      dropped += 1;
      continue;
    }
    const clean = sanitizeDetailValue(key, value);
    if (clean === null) {
      dropped += 1;
      continue;
    }
    scrubbed += clean.scrubbed;
    dropped += clean.dropped;
    if (clean.value !== null) {
      if (Object.keys(detail).length < 24) detail[key] = clean.value;
      else dropped += 1;
    }
  }
  return { detail, scrubbed, dropped };
}

function sanitizeIdentifier(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  return isUuidV4(value) ? value : null;
}

export interface SanitizeDraftOutcome {
  draft: ActivityEventDraft | null;
  scrubbed: number;
  dropped: number;
}

/**
 * Validates and scrubs a browser event before it enters memory:
 * - route, kind, stage, control, source and identifiers are bounded/allowlisted and scrubbed;
 * - detail keys and values are allowlisted; secret-shaped values are removed;
 * - events exceeding the per-event byte cap are rejected.
 */
export function sanitizeEventDraft(input: ActivityEventDraft): SanitizeDraftOutcome {
  let scrubbed = 0;
  let dropped = 0;

  const kind = input.kind;
  if (typeof kind !== 'string' || !SAFE_KINDS.has(kind)) {
    return { draft: null, scrubbed, dropped: dropped + 1 };
  }
  const stages = ACTIVITY_STAGES_BY_KIND[kind as ActivityKind] as readonly string[];
  const stage = typeof input.stage === 'string' ? input.stage : '';
  if (!stages.includes(stage) || containsSecret(stage)) {
    return { draft: null, scrubbed: scrubbed + (containsSecret(stage) ? 1 : 0), dropped: dropped + 1 };
  }
  const route = safeCode(input.route);
  if (route === null) {
    return {
      draft: null,
      scrubbed: scrubbed + (typeof input.route === 'string' && containsSecret(input.route) ? 1 : 0),
      dropped: dropped + 1,
    };
  }

  const action = sanitizeIdentifier(input.action);
  const parent = sanitizeIdentifier(input.parent);
  const request = sanitizeIdentifier(input.request);
  const form = sanitizeIdentifier(input.form);
  if (action === null || parent === null || request === null || form === null) {
    return { draft: null, scrubbed, dropped: dropped + 1 };
  }

  let control: string | undefined;
  if (input.control !== undefined) {
    const clean = safeCode(input.control);
    if (clean === null) {
      if (containsSecret(input.control)) scrubbed += 1;
      return { draft: null, scrubbed, dropped: dropped + 1 };
    }
    control = clean;
  }

  let source: ActivitySource | undefined;
  if (input.source !== undefined) {
    const clean = safeSource(input.source);
    if (clean === null) return { draft: null, scrubbed, dropped: dropped + 1 };
    source = clean;
  }

  let durationMs: number | undefined;
  if (input.durationMs !== undefined) {
    if (!Number.isFinite(input.durationMs) || input.durationMs < 0 || input.durationMs > 86_400_000) {
      dropped += 1;
    } else {
      durationMs = input.durationMs;
    }
  }

  const cleanDetail = sanitizeDetail(input.detail);
  scrubbed += cleanDetail.scrubbed;
  dropped += cleanDetail.dropped;

  const draft: ActivityEventDraft = {
    route,
    kind: kind as ActivityKind,
    stage,
    ...(action !== undefined ? { action } : {}),
    ...(parent !== undefined ? { parent } : {}),
    ...(control !== undefined ? { control } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(request !== undefined ? { request } : {}),
    ...(form !== undefined ? { form } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    detail: cleanDetail.detail,
  };

  if (utf8Bytes(JSON.stringify({ ...draft, seq: 1, wallMs: 0, monoMs: 0 })) > 768) {
    // Detail is optional; retry without it before rejecting the event.
    const slim: ActivityEventDraft = { ...draft, detail: {} };
    if (utf8Bytes(JSON.stringify({ ...slim, seq: 1, wallMs: 0, monoMs: 0 })) > 768) {
      return { draft: null, scrubbed, dropped: dropped + 1 };
    }
    return { draft: slim, scrubbed, dropped: dropped + 1 };
  }
  return { draft, scrubbed, dropped };
}

/** Validates untrusted policy props from the authenticated shell or lease response. */
export function sanitizePolicy(input: unknown): ActivityPolicyState | null {
  if (typeof input !== 'object' || input === null) return null;
  const raw = input as Record<string, unknown>;
  const mode = safeMode(raw['mode']);
  const surface = safeSurface(raw['surface']);
  if (mode === null || mode === 'off' || surface === null) return null;
  const policy = raw['policy'];
  if (typeof policy !== 'number' || !Number.isInteger(policy) || policy < 1) return null;
  const leaseUntilMs = raw['leaseUntilMs'];
  const expiresAtMs = raw['expiresAtMs'];
  if (
    typeof leaseUntilMs !== 'number' ||
    !Number.isFinite(leaseUntilMs) ||
    leaseUntilMs <= 0 ||
    typeof expiresAtMs !== 'number' ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= 0 ||
    expiresAtMs < leaseUntilMs
  ) {
    return null;
  }
  const sessionAlias = raw['sessionAlias'];
  if (!isUuidV4(sessionAlias)) return null;
  const build = safeCode(raw['build']) ?? 'unknown';
  return { mode, policy, leaseUntilMs, expiresAtMs, sessionAlias, build, surface };
}

export interface LeaseResponseOutcome {
  mode: ActivityMode;
  policy: ActivityPolicyState | null;
}

/** Parses an untrusted lease response; active policy is fail-closed on any invalid field. */
export function parseLeaseResponse(body: unknown, surface: ActivitySurface): LeaseResponseOutcome {
  if (typeof body !== 'object' || body === null) return { mode: 'off', policy: null };
  const raw = body as Record<string, unknown>;
  const mode = safeMode(raw['mode']);
  if (mode === null || mode === 'off') return { mode: 'off', policy: null };
  const policy = sanitizePolicy({ ...raw, surface: raw['surface'] ?? surface });
  if (policy === null) return { mode: 'off', policy: null };
  return { mode: policy.mode, policy };
}

export interface ReceiptOutcome {
  leaseUntilMs: number | null;
  policy: number | null;
}

/** Validates a 200 receipt; invalid or mismatched receipts never extend a lease. */
export function parseReceipt(
  body: unknown,
  expectedBatch: string,
  capExpiresAtMs: number,
  nowMs: number,
): ReceiptOutcome {
  if (typeof body !== 'object' || body === null) return { leaseUntilMs: null, policy: null };
  const raw = body as Record<string, unknown>;
  if (raw['batch'] !== expectedBatch) return { leaseUntilMs: null, policy: null };
  const lease = raw['leaseUntilMs'];
  const policy = raw['policy'];
  if (
    typeof lease !== 'number' ||
    !Number.isFinite(lease) ||
    typeof policy !== 'number' ||
    !Number.isInteger(policy) ||
    policy < 0
  ) {
    return { leaseUntilMs: null, policy: null };
  }
  return {
    leaseUntilMs: Math.min(lease, capExpiresAtMs, nowMs + 60_000),
    policy,
  };
}
