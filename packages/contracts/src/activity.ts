// Strict Zod v4 contracts for Business OS testing diagnostics (Contract v1).
// Server and test code import from `@bos/contracts`; browser bundles import pure constants/types only.
import { z } from 'zod';

import {
  ACTIVITY_CONTRACT_VERSION,
  ACTIVITY_KINDS,
  ACTIVITY_LOSS_CODES,
  ACTIVITY_MAX_BATCH_BYTES,
  ACTIVITY_MAX_CODE_BYTES,
  ACTIVITY_MAX_DURATION_MS,
  ACTIVITY_MAX_EVENTS_PER_BATCH,
  ACTIVITY_MAX_EVENT_BYTES,
  ACTIVITY_MAX_LOSS_RANGES,
  ACTIVITY_MODES,
  ACTIVITY_QUERY_DEFAULT_LIMIT,
  ACTIVITY_QUERY_MAX_LIMIT,
  ACTIVITY_SOURCES,
  ACTIVITY_SURFACES,
  ACTIVITY_VITAL_NAMES,
} from './constants/activity.js';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ASCII_CODE_RE = /^[\x21-\x7e]{1,64}$/;

export const ActivityUuidSchema = z.string().regex(UUID_V4_RE, 'must be a canonical UUID v4');
export const ActivityCodeSchema = z
  .string()
  .min(1)
  .max(ACTIVITY_MAX_CODE_BYTES)
  .regex(ASCII_CODE_RE, 'must be bounded ASCII code');

export const ActivityModeSchema = z.enum(ACTIVITY_MODES);
export const ActivitySurfaceSchema = z.enum(ACTIVITY_SURFACES);
export const DiagEventKindSchema = z.enum(ACTIVITY_KINDS);
export const ActivitySourceSchema = z.enum(ACTIVITY_SOURCES);
export const ActivityLossCodeSchema = z.enum(ACTIVITY_LOSS_CODES);
export const ActivityVitalNameSchema = z.enum(ACTIVITY_VITAL_NAMES);

/** Secret-key names that are ALWAYS stripped/redacted regardless of opt-in or mode. */
const SECRET_KEY_RE =
  /(?:pass(?:word|wd|phrase)?|secret|token|authorization|cookie|set-cookie|credential|api[-_]?key|private[-_]?key|step[-_]?up|id[-_]?token|refresh[-_]?token|access[-_]?token|csrf|session[-_]?id)/i;

/** Secret-shaped string patterns that are ALWAYS scrubbed regardless of opt-in or mode. */
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, // JWT
  /-----BEGIN\s+[A-Z0-9\s-]*PRIVATE\s+KEY-----/i,
  /\b(?:sk|pk|ghp|gho|ghs|glpat|xox[baprs])[-_][A-Za-z0-9_-]{12,}/,
  /\b[A-Za-z0-9+/=_-]{48,}\b/, // high-entropy blob >=48 chars
];

export const REDACTED_MARKER = '[REDACTED-SECRET]' as const;

export function looksLikeSecret(value: string): boolean {
  return SECRET_VALUE_PATTERNS.some((re) => re.test(value));
}

export interface ScrubResult<T> {
  value: T;
  scrubbedCount: number;
}

/**
 * Recursively scrubs secret keys and secret-shaped string values while preserving
 * non-secret business fields (lead.title, quotation.amount, invoice.dueDate, etc.).
 * Bounds recursion depth to 6 and caps string lengths to 256 characters.
 */
export function scrubSecretShape(input: unknown, maxDepth = 6): ScrubResult<unknown> {
  let scrubbedCount = 0;

  function walk(val: unknown, depth: number): unknown {
    if (val === null || val === undefined) return val;
    if (typeof val === 'boolean' || typeof val === 'number') {
      return typeof val === 'number' && !Number.isFinite(val) ? null : val;
    }
    if (typeof val === 'string') {
      if (looksLikeSecret(val)) {
        scrubbedCount += 1;
        return REDACTED_MARKER;
      }
      return val.length > 256 ? `${val.slice(0, 253)}...` : val;
    }
    if (depth >= maxDepth) return '[TRUNCATED]';
    if (Array.isArray(val)) {
      return val.slice(0, 24).map((item) => walk(item, depth + 1));
    }
    if (typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>).slice(0, 32)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (SECRET_KEY_RE.test(k)) {
          scrubbedCount += 1;
          out[k] = REDACTED_MARKER;
        } else {
          out[k] = walk(v, depth + 1);
        }
      }
      return out;
    }
    return String(val).slice(0, 64);
  }

  return { value: walk(input, 0), scrubbedCount };
}

/** Bounded JSON detail payload (sanitized & <= 24 keys). */
export const ActivityDetailScalarSchema = z.union([
  z.string().max(256),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const ActivityDetailSchema = z
  .record(
    z.string().min(1).max(64).regex(/^[a-zA-Z0-9._-]+$/),
    z.union([
      ActivityDetailScalarSchema,
      z.array(ActivityDetailScalarSchema).max(16),
      z.record(z.string().min(1).max(48), ActivityDetailScalarSchema),
    ]),
  )
  .refine((obj) => Object.keys(obj).length <= 24, 'detail must have at most 24 keys');

export const ActivityLossRangeSchema = z
  .object({
    reason: ActivityLossCodeSchema,
    first: z.number().int().min(1),
    last: z.number().int().min(1),
    count: z.number().int().min(1).max(100_000),
  })
  .strict()
  .refine((r) => r.last >= r.first, 'loss range last must be >= first');

export const ActivityEventSchema = z
  .object({
    seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    wallMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    monoMs: z.number().finite().min(0).max(ACTIVITY_MAX_DURATION_MS),
    route: ActivityCodeSchema,
    kind: DiagEventKindSchema,
    stage: ActivityCodeSchema,
    action: ActivityUuidSchema.optional(),
    parent: ActivityUuidSchema.optional(),
    control: ActivityCodeSchema.optional(),
    source: ActivitySourceSchema.optional(),
    request: ActivityUuidSchema.optional(),
    form: ActivityUuidSchema.optional(),
    durationMs: z.number().finite().min(0).max(ACTIVITY_MAX_DURATION_MS).optional(),
    detail: ActivityDetailSchema.default({}),
  })
  .strict()
  .refine(
    (ev) => new TextEncoder().encode(JSON.stringify(ev)).byteLength <= ACTIVITY_MAX_EVENT_BYTES,
    `event must be <= ${ACTIVITY_MAX_EVENT_BYTES} UTF-8 bytes`,
  );

export type ActivityEvent = z.infer<typeof ActivityEventSchema>;

export const ActivityBatchSchema = z
  .object({
    v: z.literal(ACTIVITY_CONTRACT_VERSION),
    policy: z.number().int().min(1),
    build: ActivityCodeSchema,
    sessionAlias: ActivityUuidSchema,
    tab: ActivityUuidSchema,
    doc: ActivityUuidSchema,
    batch: ActivityUuidSchema,
    sentMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    lost: z.array(ActivityLossRangeSchema).max(ACTIVITY_MAX_LOSS_RANGES).default([]),
    events: z.array(ActivityEventSchema).max(ACTIVITY_MAX_EVENTS_PER_BATCH),
  })
  .strict()
  .refine(
    (b) => b.events.length > 0 || b.lost.length > 0,
    'batch must contain at least one event or loss range',
  )
  .refine(
    (b) => new TextEncoder().encode(JSON.stringify(b)).byteLength <= ACTIVITY_MAX_BATCH_BYTES,
    `batch must be <= ${ACTIVITY_MAX_BATCH_BYTES} UTF-8 bytes`,
  );

export type ActivityBatch = z.infer<typeof ActivityBatchSchema>;

export const ActivityReceiptSchema = z
  .object({
    batch: ActivityUuidSchema,
    accepted: z.number().int().min(0),
    duplicates: z.number().int().min(0),
    receivedMs: z.number().int().min(0),
    leaseUntilMs: z.number().int().min(0),
    policy: z.number().int().min(0),
  })
  .strict();

export type ActivityReceipt = z.infer<typeof ActivityReceiptSchema>;

export const ActivityPolicyResponseSchema = z
  .object({
    mode: ActivityModeSchema,
    policy: z.number().int().min(0),
    leaseUntilMs: z.number().int().min(0),
    expiresAtMs: z.number().int().min(0),
    sessionAlias: ActivityUuidSchema.optional(),
    build: ActivityCodeSchema.optional(),
    optIn: z.boolean().optional(),
  })
  .strict();

export type ActivityPolicyResponse = z.infer<typeof ActivityPolicyResponseSchema>;

export const ActivityLeaseRequestSchema = z
  .object({
    sessionAlias: ActivityUuidSchema,
    tab: ActivityUuidSchema.optional(),
  })
  .strict();

/** Server-verified envelope forwarded by the BFF over private mTLS listener. */
export const ActivityIngestEnvelopeSchema = z
  .object({
    v: z.literal(ACTIVITY_CONTRACT_VERSION),
    surface: ActivitySurfaceSchema,
    environment: ActivityCodeSchema,
    service: ActivityCodeSchema,
    nonce: ActivityUuidSchema,
    sentAtMs: z.number().int().min(0),
    binding: z
      .object({
        tenantId: z.string().uuid(),
        organizationId: z.string().uuid(),
        idpOrgId: z.string().min(1).max(128),
        orgKind: z.enum(['staff', 'customer', 'vendor']),
        partyId: z.string().uuid().optional(),
        userId: z.string().uuid(),
        sessionAlias: ActivityUuidSchema,
        optIn: z.boolean(),
        mode: ActivityModeSchema,
      })
      .strict(),
    webBuild: ActivityCodeSchema,
    ingestRequestId: ActivityCodeSchema,
    batch: ActivityBatchSchema,
  })
  .strict();

export type ActivityIngestEnvelope = z.infer<typeof ActivityIngestEnvelopeSchema>;

/** Server-side fact produced by Next, API, or Worker async writer. */
export const ServiceFactSchema = z
  .object({
    v: z.literal(ACTIVITY_CONTRACT_VERSION),
    sourceEventId: ActivityUuidSchema,
    environment: ActivityCodeSchema,
    service: z.enum(['workspace', 'portal', 'api', 'worker', 'edge']),
    build: ActivityCodeSchema,
    occurredAtMs: z.number().int().min(0),
    scoped: z.boolean(),
    tenantId: z.string().uuid().optional(),
    organizationId: z.string().uuid().optional(),
    actorId: z.string().uuid().optional(),
    orgKind: z.enum(['staff', 'customer', 'vendor']).optional(),
    partyId: z.string().uuid().optional(),
    requestId: ActivityCodeSchema.optional(),
    traceId: ActivityCodeSchema.optional(),
    spanId: ActivityCodeSchema.optional(),
    action: ActivityUuidSchema.optional(),
    route: ActivityCodeSchema.optional(),
    kind: DiagEventKindSchema,
    stage: ActivityCodeSchema,
    result: z.enum(['success', 'failure', 'unknown', 'info']).default('info'),
    durationMs: z.number().finite().min(0).max(ACTIVITY_MAX_DURATION_MS).optional(),
    detail: ActivityDetailSchema.default({}),
  })
  .strict();

export type ServiceFact = z.infer<typeof ServiceFactSchema>;

/** User telemetry opt-in preference payload (`Settings > Telemetry`). */
export const TelemetryPreferenceSchema = z
  .object({
    optIn: z.boolean(),
  })
  .strict();

export type TelemetryPreference = z.infer<typeof TelemetryPreferenceSchema>;

/** Admin diagnostic search query (POST /v1/diagnostics/search). Sensitive IDs travel in body only. */
export const ActivitySearchQuerySchema = z
  .object({
    fromMs: z.number().int().min(0),
    toMs: z.number().int().min(0),
    surface: ActivitySurfaceSchema.optional(),
    release: ActivityCodeSchema.optional(),
    kind: DiagEventKindSchema.optional(),
    result: z.enum(['success', 'failure', 'unknown', 'info']).optional(),
    route: ActivityCodeSchema.optional(),
    actorId: z.string().uuid().optional(),
    sessionAlias: ActivityUuidSchema.optional(),
    tabId: ActivityUuidSchema.optional(),
    requestId: ActivityCodeSchema.optional(),
    traceId: ActivityCodeSchema.optional(),
    actionId: ActivityUuidSchema.optional(),
    partyId: z.string().uuid().optional(),
    cursor: z.string().max(256).optional(),
    limit: z.number().int().min(1).max(ACTIVITY_QUERY_MAX_LIMIT).default(ACTIVITY_QUERY_DEFAULT_LIMIT),
  })
  .strict()
  .refine((q) => q.toMs >= q.fromMs, 'toMs must be >= fromMs');

export type ActivitySearchQuery = z.infer<typeof ActivitySearchQuerySchema>;

export const ActivityDetailQuerySchema = z
  .object({
    eventId: z.string().uuid(),
    receivedDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();

export const ActivityPolicyUpdateSchema = z
  .object({
    environment: ActivityCodeSchema,
    surface: ActivitySurfaceSchema,
    mode: ActivityModeSchema,
    expiresAtMs: z.number().int().min(0),
    disabled: z.boolean().optional(),
  })
  .strict();

export type ActivityPolicyUpdate = z.infer<typeof ActivityPolicyUpdateSchema>;

export const ActivityRecordSchema = z
  .object({
    id: z.string().uuid(),
    receivedDay: z.string(),
    receivedAt: z.string(),
    occurredAt: z.string(),
    surface: z.string(),
    service: z.string(),
    build: z.string(),
    route: z.string(),
    kind: z.string(),
    stage: z.string(),
    result: z.string(),
    source: z.string().nullable(),
    seq: z.number().int().nullable(),
    docId: z.string().nullable(),
    tabId: z.string().nullable(),
    sessionAlias: z.string().nullable(),
    actionId: z.string().nullable(),
    requestId: z.string().nullable(),
    traceId: z.string().nullable(),
    durationMs: z.number().nullable(),
    detail: z.record(z.string(), z.unknown()),
    trusted: z.boolean(),
  })
  .strict();

export type ActivityRecord = z.infer<typeof ActivityRecordSchema>;

export const ActivitySearchResponseSchema = z
  .object({
    items: z.array(ActivityRecordSchema),
    nextCursor: z.string().nullable(),
    truncated: z.boolean(),
  })
  .strict();

export type ActivitySearchResponse = z.infer<typeof ActivitySearchResponseSchema>;
