// Strict Zod v4 contracts for Business OS testing diagnostics (Contract v1).
// Server and test code import from `@bos/contracts`; browser bundles import pure constants/types only.
import { z } from 'zod';

import {
  ACTIVITY_CAUSES,
  ACTIVITY_CHOICE_TYPES,
  ACTIVITY_COMMON_DETAIL_KEYS,
  ACTIVITY_CONTRACT_VERSION,
  ACTIVITY_DETAIL_KEYS_BY_KIND,
  ACTIVITY_ERROR_CLASSIFICATIONS,
  ACTIVITY_ERROR_FAMILIES,
  ACTIVITY_FILE_TYPES,
  ACTIVITY_HARD_END_UTC,
  ACTIVITY_KINDS,
  ACTIVITY_LOSS_CODES,
  ACTIVITY_MARKERS,
  ACTIVITY_MAX_BATCH_BYTES,
  ACTIVITY_MAX_BUSINESS_VALUE_CHARS,
  ACTIVITY_MAX_CODE_BYTES,
  ACTIVITY_MAX_DURATION_MS,
  ACTIVITY_MAX_EVENTS_PER_BATCH,
  ACTIVITY_MAX_EVENT_BYTES,
  ACTIVITY_MAX_LOSS_RANGES,
  ACTIVITY_METHODS,
  ACTIVITY_MODES,
  ACTIVITY_NAVIGATIONS,
  ACTIVITY_QUERY_DEFAULT_LIMIT,
  ACTIVITY_QUERY_MAX_LIMIT,
  ACTIVITY_SAFE_BUSINESS_FIELDS,
  ACTIVITY_SCAN_RESULTS,
  ACTIVITY_SIDES,
  ACTIVITY_SIZE_BUCKETS,
  ACTIVITY_SOURCES,
  ACTIVITY_SPECIAL_ROUTE_CODES,
  ACTIVITY_STAGES_BY_KIND,
  ACTIVITY_SURFACES,
  ACTIVITY_UNITS,
  ACTIVITY_VITAL_NAMES,
  type ActivityBusinessField,
  type ActivityKind,
} from './constants/activity.js';
import { ACTIVITY_ROUTES } from './constants/activity-routes.js';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,63}$/;
const SAFE_CONTROL_RE = /^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/;
const CURSOR_RE = /^[\x21-\x7e]{1,256}$/;
const DIGEST_RE = /^[0-9a-f]{8,64}$/i;
const AMOUNT_RE = /^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PRINTABLE_TEXT_RE = /^[^\x00-\x1F\x7F]*$/u;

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

const STAGE_CODES = new Set<string>(Object.values(ACTIVITY_STAGES_BY_KIND).flat());
const ROUTE_CODES = new Set<string>([
  ...Object.values(ACTIVITY_ROUTES).flatMap((entries) => entries.map((entry) => entry.code)),
  ...ACTIVITY_SPECIAL_ROUTE_CODES,
]);
const APPROVED_BUSINESS_FIELDS = new Set<string>(ACTIVITY_SAFE_BUSINESS_FIELDS);
const DETAIL_KEY_NAMES = new Set<string>([
  ...ACTIVITY_COMMON_DETAIL_KEYS,
  ...(Object.values(ACTIVITY_DETAIL_KEYS_BY_KIND) as readonly (readonly string[])[]).flat(),
]);

export const ActivityUuidSchema = z.string().regex(UUID_V4_RE, 'must be a canonical UUID v4');

/** Bounded ASCII code (build, environment, request id, ...). Secret-shaped codes are rejected. */
export const ActivityCodeSchema = z
  .string()
  .refine(
    (value) => value === REDACTED_MARKER || (SAFE_CODE_RE.test(value) && !looksLikeSecret(value)),
    'must be a bounded safe code',
  );

export const ActivityRouteSchema = z
  .string()
  .refine((value) => ROUTE_CODES.has(value), 'must be a known route code');

export const ActivityStageSchema = z
  .string()
  .refine(
    (value) => value === REDACTED_MARKER || STAGE_CODES.has(value),
    'must be a known activity stage',
  );

export const ActivityControlSchema = z
  .string()
  .max(ACTIVITY_MAX_CODE_BYTES)
  .regex(SAFE_CONTROL_RE, 'must be a stable lowercase control code')
  .refine((value) => !looksLikeSecret(value), 'must not be secret-shaped');

const ActivityOrgIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'must be a bounded organization id')
  .refine((value) => !looksLikeSecret(value), 'must not be secret-shaped');

export const ActivityModeSchema = z.enum(ACTIVITY_MODES);
export const ActivitySurfaceSchema = z.enum(ACTIVITY_SURFACES);
export const DiagEventKindSchema = z.enum(ACTIVITY_KINDS);
export const ActivitySourceSchema = z.enum(ACTIVITY_SOURCES);
export const ActivityLossCodeSchema = z.enum(ACTIVITY_LOSS_CODES);
export const ActivityVitalNameSchema = z.enum(ACTIVITY_VITAL_NAMES);
export const ActivityBusinessFieldSchema = z.enum(ACTIVITY_SAFE_BUSINESS_FIELDS);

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

/** Bounded flat scalar used in safe detail payloads. */
export const ActivityDetailScalarSchema = z.union([
  z.string().max(256),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

const DetailTextScalarSchema = z.union([
  z.string().max(256),
  z.number().finite(),
  z.boolean(),
]);
const DetailSafeScalarSchema = z.union([
  ActivityCodeSchema,
  z.number().finite(),
  z.boolean(),
]);
const DetailBoolSchema = z.boolean();
const DetailIntSchema = (max: number) => z.number().int().min(0).max(max);
const DetailEnumSchema = (values: readonly string[]) =>
  z.string().refine((value) => values.includes(value), 'must be an allowed vocabulary value');

type BusinessValueKind = 'text' | 'code' | 'amount' | 'date';

const BUSINESS_FIELD_RULES = {
  'lead.title': 'text',
  'lead.companyName': 'text',
  'lead.source': 'code',
  'lead.stage': 'code',
  'opportunity.title': 'text',
  'opportunity.stage': 'code',
  'quotation.number': 'code',
  'quotation.status': 'code',
  'quotation.amount': 'amount',
  'quotation.currency': 'code',
  'invoice.number': 'code',
  'invoice.status': 'code',
  'invoice.amount': 'amount',
  'invoice.dueDate': 'date',
  'project.name': 'text',
  'project.status': 'code',
  'rfq.number': 'code',
  'rfq.status': 'code',
  'receipt.number': 'code',
  'delivery.number': 'code',
  'form.field': 'code',
  'form.errorCode': 'code',
} as const satisfies Record<ActivityBusinessField, BusinessValueKind>;

export function isAllowedBusinessValue(field: ActivityBusinessField, value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string' && looksLikeSecret(value)) return false;
  const kind: BusinessValueKind = BUSINESS_FIELD_RULES[field];
  switch (kind) {
    case 'text':
      return (
        typeof value === 'string' &&
        value.length <= ACTIVITY_MAX_BUSINESS_VALUE_CHARS &&
        PRINTABLE_TEXT_RE.test(value)
      );
    case 'code':
      return (
        typeof value === 'string' &&
        value.length <= ACTIVITY_MAX_CODE_BYTES &&
        (value === REDACTED_MARKER || SAFE_CODE_RE.test(value))
      );
    case 'amount':
      if (typeof value === 'number') {
        return Number.isFinite(value) && value >= 0 && value <= 1_000_000_000_000_000;
      }
      return typeof value === 'string' && value.length <= 32 && AMOUNT_RE.test(value);
    case 'date':
      return typeof value === 'string' && DATE_RE.test(value);
  }
}

const DETAIL_KEY_VALIDATORS: Record<string, z.ZodTypeAny> = {
  route: ActivityCodeSchema,
  code: ActivityCodeSchema,
  index: DetailIntSchema(100_000),
  changed: DetailBoolSchema,
  cleared: DetailBoolSchema,
  duplicate: DetailBoolSchema,
  search: DetailBoolSchema,
  record: ActivityUuidSchema,
  family: ActivityCodeSchema,
  trigger: ActivityCodeSchema,
  outcome: ActivityCodeSchema,
  size: DetailSafeScalarSchema,
  bucket: ActivityCodeSchema,
  scan: ActivityCodeSchema,
  field: ActivityCodeSchema,
  value: DetailTextScalarSchema,
  before: DetailTextScalarSchema,
  after: DetailTextScalarSchema,
  from: ActivityRouteSchema,
  to: ActivityRouteSchema,
  navigation: DetailEnumSchema(ACTIVITY_NAVIGATIONS),
  filterKey: ActivityCodeSchema,
  filterState: DetailSafeScalarSchema,
  paintMs: z.number().finite().min(0).max(ACTIVITY_MAX_DURATION_MS),
  releaseMismatch: DetailBoolSchema,
  committed: DetailBoolSchema,
  visible: DetailBoolSchema,
  count: DetailIntSchema(1_000_000),
  marker: DetailEnumSchema(ACTIVITY_MARKERS),
  releaseMarker: DetailBoolSchema,
  webBuild: ActivityCodeSchema,
  apiBuild: ActivityCodeSchema,
  workerBuild: ActivityCodeSchema,
  profile: ActivityCodeSchema,
  gitSha: ActivityCodeSchema,
  component: ActivityCodeSchema,
  region: ActivityCodeSchema,
  enabled: DetailBoolSchema,
  checked: DetailBoolSchema,
  ctrl: DetailBoolSchema,
  alt: DetailBoolSchema,
  shift: DetailBoolSchema,
  meta: DetailBoolSchema,
  choiceType: DetailEnumSchema(ACTIVITY_CHOICE_TYPES),
  selectedIndex: DetailIntSchema(100_000),
  dirty: DetailBoolSchema,
  choice: DetailSafeScalarSchema,
  resultCount: DetailIntSchema(100_000),
  previous: DetailSafeScalarSchema,
  next: DetailSafeScalarSchema,
  cause: DetailEnumSchema(ACTIVITY_CAUSES),
  edit: DetailIntSchema(1_000_000),
  dirtyCount: DetailIntSchema(1_000_000),
  rule: ActivityCodeSchema,
  side: DetailEnumSchema(ACTIVITY_SIDES),
  reason: ActivityCodeSchema,
  errorCode: ActivityCodeSchema,
  method: DetailEnumSchema(ACTIVITY_METHODS),
  operation: ActivityCodeSchema,
  status: z.number().int().min(100).max(599),
  retry: z.union([z.boolean(), DetailIntSchema(100)]),
  permission: ActivityCodeSchema,
  fileType: DetailEnumSchema(ACTIVITY_FILE_TYPES),
  sizeBucket: DetailEnumSchema(ACTIVITY_SIZE_BUCKETS),
  scanResult: DetailEnumSchema(ACTIVITY_SCAN_RESULTS),
  progress: DetailIntSchema(4),
  classification: DetailEnumSchema(ACTIVITY_ERROR_CLASSIFICATIONS),
  errorFamily: DetailEnumSchema(ACTIVITY_ERROR_FAMILIES),
  digest: z.string().regex(DIGEST_RE, 'must be a bounded hex digest'),
  lineno: DetailIntSchema(1_000_000),
  colno: DetailIntSchema(1_000_000),
  frame: ActivityCodeSchema,
  reference: ActivityCodeSchema,
  unsupportedVersion: ActivityCodeSchema,
  fallbackRendered: DetailBoolSchema,
  recovered: DetailBoolSchema,
  metric: DetailEnumSchema(ACTIVITY_VITAL_NAMES),
  unit: DetailEnumSchema(ACTIVITY_UNITS),
  metricValue: z.number().finite().min(0).max(1_000_000_000),
};

for (const field of ACTIVITY_SAFE_BUSINESS_FIELDS) {
  DETAIL_KEY_VALIDATORS[field] = DetailTextScalarSchema;
}

function validateDetail(
  obj: Record<string, string | number | boolean | null>,
  ctx: z.RefinementCtx,
): void {
  const keys = Object.keys(obj);
  if (keys.length > 24) {
    ctx.addIssue({ code: 'custom', message: 'detail must have at most 24 keys' });
  }
  const businessField = typeof obj['field'] === 'string' ? obj['field'] : undefined;
  for (const key of keys) {
    if (!DETAIL_KEY_NAMES.has(key)) {
      ctx.addIssue({ code: 'custom', path: [key], message: `detail key ${key} is not allowed` });
      continue;
    }
    const value = obj[key];
    if (value === null) {
      ctx.addIssue({ code: 'custom', path: [key], message: `detail.${key} cannot be null` });
      continue;
    }
    if (value === REDACTED_MARKER) continue;
    const validator = DETAIL_KEY_VALIDATORS[key];
    if (!validator || !validator.safeParse(value).success) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `detail.${key} is not in the allowed safe vocabulary`,
      });
      continue;
    }
    if (APPROVED_BUSINESS_FIELDS.has(key) && !isAllowedBusinessValue(key as ActivityBusinessField, value)) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `detail.${key} is outside the bounded domain for that business field`,
      });
    }
  }
  for (const valueKey of ['value', 'before', 'after'] as const) {
    if (!(valueKey in obj)) continue;
    if (!businessField || !APPROVED_BUSINESS_FIELDS.has(businessField)) {
      ctx.addIssue({
        code: 'custom',
        path: [valueKey],
        message: `detail.${valueKey} requires an allowlisted business field`,
      });
      continue;
    }
    if (!isAllowedBusinessValue(businessField as ActivityBusinessField, obj[valueKey])) {
      ctx.addIssue({
        code: 'custom',
        path: [valueKey],
        message: `detail.${valueKey} is outside the bounded domain for ${businessField}`,
      });
    }
  }
}

export const ActivityDetailSchema = z
  .record(z.string().min(1).max(64), ActivityDetailScalarSchema)
  .superRefine((obj, ctx) => {
    validateDetail(obj, ctx);
  });

function validateDetailKeysForKind(
  kind: ActivityKind,
  detail: Record<string, string | number | boolean | null>,
  ctx: z.RefinementCtx,
): void {
  const allowed = new Set<string>([
    ...ACTIVITY_COMMON_DETAIL_KEYS,
    ...(ACTIVITY_DETAIL_KEYS_BY_KIND[kind] as readonly string[]),
  ]);
  for (const key of Object.keys(detail)) {
    if (!allowed.has(key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['detail', key],
        message: `detail.${key} is not allowed for kind ${kind}`,
      });
    }
  }
  if (
    kind === 'vital' &&
    Object.keys(detail).length > 0 &&
    !('metric' in detail && 'unit' in detail && 'metricValue' in detail)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['detail'],
      message: 'vital detail requires metric, unit and metricValue',
    });
  }
}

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
    route: ActivityRouteSchema,
    kind: DiagEventKindSchema,
    stage: ActivityStageSchema,
    action: ActivityUuidSchema.optional(),
    parent: ActivityUuidSchema.optional(),
    control: ActivityControlSchema.optional(),
    source: ActivitySourceSchema.optional(),
    request: ActivityUuidSchema.optional(),
    form: ActivityUuidSchema.optional(),
    durationMs: z.number().finite().min(0).max(ACTIVITY_MAX_DURATION_MS).optional(),
    detail: ActivityDetailSchema.default({}),
  })
  .strict()
  .superRefine((ev, ctx) => {
    const stages = ACTIVITY_STAGES_BY_KIND[ev.kind] as readonly string[];
    if (ev.stage === REDACTED_MARKER || !stages.includes(ev.stage)) {
      ctx.addIssue({
        code: 'custom',
        path: ['stage'],
        message: `stage ${ev.stage} is not allowed for kind ${ev.kind}`,
      });
    }
    validateDetailKeysForKind(ev.kind, ev.detail, ctx);
  })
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
  .strict()
  .refine(
    (res) =>
      res.mode === 'off'
        ? res.leaseUntilMs === 0 && res.expiresAtMs === 0
        : res.policy >= 1 && res.leaseUntilMs > 0 && res.expiresAtMs >= res.leaseUntilMs,
    'policy lease and expiry must match the selected mode',
  );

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
        tenantId: ActivityUuidSchema,
        organizationId: ActivityUuidSchema,
        idpOrgId: ActivityOrgIdSchema,
        orgKind: z.enum(['staff', 'customer', 'vendor']),
        partyId: ActivityUuidSchema.optional(),
        userId: ActivityUuidSchema,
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
    tenantId: ActivityUuidSchema.optional(),
    organizationId: ActivityUuidSchema.optional(),
    actorId: ActivityUuidSchema.optional(),
    orgKind: z.enum(['staff', 'customer', 'vendor']).optional(),
    partyId: ActivityUuidSchema.optional(),
    requestId: ActivityCodeSchema.optional(),
    traceId: ActivityCodeSchema.optional(),
    spanId: ActivityCodeSchema.optional(),
    action: ActivityUuidSchema.optional(),
    route: ActivityCodeSchema.optional(),
    kind: DiagEventKindSchema,
    stage: ActivityStageSchema,
    result: z.enum(['success', 'failure', 'unknown', 'info']).default('info'),
    durationMs: z.number().finite().min(0).max(ACTIVITY_MAX_DURATION_MS).optional(),
    detail: ActivityDetailSchema.default({}),
  })
  .strict()
  .superRefine((fact, ctx) => {
    if (fact.stage !== REDACTED_MARKER) {
      const stages = ACTIVITY_STAGES_BY_KIND[fact.kind] as readonly string[];
      if (!stages.includes(fact.stage)) {
        ctx.addIssue({
          code: 'custom',
          path: ['stage'],
          message: `stage ${fact.stage} is not allowed for kind ${fact.kind}`,
        });
      }
    }
    validateDetailKeysForKind(fact.kind, fact.detail, ctx);
    if (fact.scoped) {
      if (!fact.tenantId || !fact.organizationId || !fact.actorId) {
        ctx.addIssue({
          code: 'custom',
          path: ['scoped'],
          message: 'scoped service fact requires tenantId, organizationId and actorId',
        });
      }
    } else if (
      fact.tenantId !== undefined ||
      fact.organizationId !== undefined ||
      fact.actorId !== undefined ||
      fact.orgKind !== undefined ||
      fact.partyId !== undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['scoped'],
        message: 'unscoped service fact must not carry tenant, entity, actor or party ids',
      });
    }
  });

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
    actorId: ActivityUuidSchema.optional(),
    sessionAlias: ActivityUuidSchema.optional(),
    tabId: ActivityUuidSchema.optional(),
    requestId: ActivityCodeSchema.optional(),
    traceId: ActivityCodeSchema.optional(),
    actionId: ActivityUuidSchema.optional(),
    partyId: ActivityUuidSchema.optional(),
    cursor: z.string().regex(CURSOR_RE, 'must be a bounded printable cursor').optional(),
    limit: z.number().int().min(1).max(ACTIVITY_QUERY_MAX_LIMIT).default(ACTIVITY_QUERY_DEFAULT_LIMIT),
  })
  .strict()
  .refine((q) => q.toMs >= q.fromMs, 'toMs must be >= fromMs');

export type ActivitySearchQuery = z.infer<typeof ActivitySearchQuerySchema>;

function isValidIsoCalendarDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export const ActivityDetailQuerySchema = z
  .object({
    eventId: ActivityUuidSchema,
    receivedDay: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine(isValidIsoCalendarDay, 'receivedDay must be a valid UTC calendar date'),
  })
  .strict();

const HARD_END_MS = Date.parse(ACTIVITY_HARD_END_UTC);

export const ActivityPolicyUpdateSchema = z
  .object({
    environment: ActivityCodeSchema,
    surface: ActivitySurfaceSchema,
    mode: ActivityModeSchema,
    expiresAtMs: z.number().int().min(0),
    disabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (update) =>
      update.disabled === true ||
      (update.expiresAtMs >= 1 && update.expiresAtMs <= HARD_END_MS),
    'policy expiry must be within the approved activation window',
  );

export type ActivityPolicyUpdate = z.infer<typeof ActivityPolicyUpdateSchema>;

export const ActivityRecordSchema = z
  .object({
    id: ActivityUuidSchema,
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
