import { createHash, randomUUID } from 'node:crypto';

import {
  ACTIVITY_COMMON_DETAIL_KEYS,
  ACTIVITY_DETAIL_KEYS_BY_KIND,
  ACTIVITY_KINDS,
  ACTIVITY_MAX_CODE_BYTES,
  ACTIVITY_MAX_DURATION_MS,
  type ActivityKind,
} from '@bos/contracts/constants';
import {
  looksLikeSecret,
  REDACTED_MARKER,
  scrubSecretShape,
  type ServiceFact,
} from '@bos/contracts';

/** A fact before the writer assigns its envelope (`v` and `sourceEventId`). */
export type ServiceFactDraft = Omit<ServiceFact, 'v' | 'sourceEventId'> & {
  sourceEventId?: string;
};

export interface SanitizedServiceFact {
  fact: ServiceFact;
  scrubbed: number;
}

const CODE_RE = new RegExp(`^[\\x21-\\x7e]{1,${ACTIVITY_MAX_CODE_BYTES}}$`);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_DETAIL_KEYS = 24;
const MAX_DETAIL_STRING = 256;

const SERVICES = ['workspace', 'portal', 'api', 'worker', 'edge'] as const;
const RESULTS = ['success', 'failure', 'unknown', 'info'] as const;
const ORG_KINDS = ['staff', 'customer', 'vendor'] as const;

const ALLOWED_DETAIL_KEYS_BY_KIND = new Map<ActivityKind, ReadonlySet<string>>(
  ACTIVITY_KINDS.map((kind) => [
    kind,
    new Set<string>([...ACTIVITY_COMMON_DETAIL_KEYS, ...ACTIVITY_DETAIL_KEYS_BY_KIND[kind]]),
  ]),
);

export type DetailScalar = string | number | boolean;
export type DetailValue = DetailScalar;

type SafeErrorCode =
  | 'stale_deployment_action_missing'
  | 'unsupported_server_action_version'
  | 'chunk_load_failed'
  | 'hydration_mismatch'
  | 'request_timeout'
  | 'request_aborted'
  | 'network_error'
  | 'api_error'
  | 'api_server_error'
  | 'api_client_error'
  | 'boundary_error'
  | 'rendered_fallback'
  | 'retry_attempted'
  | 'recovered'
  | 'exception_type_error'
  | 'exception_range_error'
  | 'exception_syntax_error'
  | 'exception_reference_error'
  | 'exception_uri_error'
  | 'exception_eval_error'
  | 'exception_unknown';

export interface SafeErrorClassification {
  stage: 'action_missing' | 'stale_suspected' | 'exception' | 'asset' | 'boundary' | 'recovered';
  code: SafeErrorCode;
  errorFamily: string;
  digest: string;
  retryable: boolean;
}

function errorDetails(err: unknown): { name: string; message: string; status?: number } {
  if (typeof err === 'string') return { name: '', message: err };
  if (err === null || typeof err !== 'object') return { name: '', message: '' };
  const record = err as { name?: unknown; message?: unknown; status?: unknown };
  let name = '';
  let message = '';
  try {
    if (typeof record.name === 'string') name = record.name;
    if (typeof record.message === 'string') message = record.message;
  } catch {
    return { name: '', message: '' };
  }
  const status =
    typeof record.status === 'number' &&
    Number.isFinite(record.status) &&
    record.status >= 0 &&
    record.status <= 999
      ? record.status
      : undefined;
  return status === undefined ? { name, message } : { name, message, status };
}

function safeDigest(parts: string): string {
  return createHash('sha256').update(parts).digest('hex').slice(0, 16);
}

function familyForName(name: string): { family: string; code: SafeErrorCode } {
  switch (name) {
    case 'TypeError':
      return { family: 'type_error', code: 'exception_type_error' };
    case 'RangeError':
      return { family: 'range_error', code: 'exception_range_error' };
    case 'SyntaxError':
      return { family: 'syntax_error', code: 'exception_syntax_error' };
    case 'ReferenceError':
      return { family: 'reference_error', code: 'exception_reference_error' };
    case 'URIError':
      return { family: 'uri_error', code: 'exception_uri_error' };
    case 'EvalError':
      return { family: 'eval_error', code: 'exception_eval_error' };
    case 'ChunkLoadError':
      return { family: 'chunk_load', code: 'chunk_load_failed' };
    case 'TimeoutError':
      return { family: 'timeout', code: 'request_timeout' };
    case 'AbortError':
      return { family: 'aborted', code: 'request_aborted' };
    default:
      return { family: name === '' ? 'unknown' : 'exception', code: 'exception_unknown' };
  }
}

/**
 * Normalizes an exception into an allow-listed classification. Never returns the raw message,
 * stack, error name or a Server Action id; only bounded codes and a non-reversible digest.
 */
export function classifyError(err: unknown): SafeErrorClassification {
  const { name, message, status } = errorDetails(err);
  const digest = safeDigest(`${name}\u0000${message}`);

  if (/Failed to find Server Action/i.test(message)) {
    return {
      stage: 'action_missing',
      code: 'stale_deployment_action_missing',
      errorFamily: 'server_action_missing',
      digest,
      retryable: false,
    };
  }
  if (/Unsupported Server Action|Server Action version|version mismatch/i.test(message)) {
    return {
      stage: 'stale_suspected',
      code: 'unsupported_server_action_version',
      errorFamily: 'server_action_version',
      digest,
      retryable: false,
    };
  }
  if (
    name === 'ChunkLoadError' ||
    /Loading chunk\s+\S+\s+failed|Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError/i.test(
      message,
    )
  ) {
    return {
      stage: 'asset',
      code: 'chunk_load_failed',
      errorFamily: 'chunk_load',
      digest,
      retryable: true,
    };
  }
  if (
    /Hydration failed|hydration mismatch|Text content does not match server-rendered HTML|There was an error while hydrating/i.test(
      message,
    )
  ) {
    return {
      stage: 'exception',
      code: 'hydration_mismatch',
      errorFamily: 'hydration',
      digest,
      retryable: false,
    };
  }
  if (name === 'TimeoutError' || /timed? ?out/i.test(message)) {
    return {
      stage: 'exception',
      code: 'request_timeout',
      errorFamily: 'timeout',
      digest,
      retryable: true,
    };
  }
  if (name === 'AbortError' || /aborted/i.test(message)) {
    return {
      stage: 'exception',
      code: 'request_aborted',
      errorFamily: 'aborted',
      digest,
      retryable: false,
    };
  }
  if (name === 'ApiError' || status !== undefined) {
    const code: SafeErrorCode =
      status !== undefined && status >= 500
        ? 'api_server_error'
        : status !== undefined && status >= 400
          ? 'api_client_error'
          : 'api_error';
    return {
      stage: 'exception',
      code,
      errorFamily: 'api_error',
      digest,
      retryable: status === undefined || status >= 500 || status === 0,
    };
  }
  if (name === 'TypeError' && /fetch|network|load failed/i.test(message)) {
    return {
      stage: 'exception',
      code: 'network_error',
      errorFamily: 'network',
      digest,
      retryable: true,
    };
  }
  const family = familyForName(name);
  return {
    stage: 'exception',
    code: family.code,
    errorFamily: family.family,
    digest,
    retryable: family.code === 'exception_type_error',
  };
}

/**
 * Dedicated allow-listed missing-action classifier kept for the U5 contract. The returned `code`
 * is always one of a fixed set; raw message/name/action id are never returned.
 */
export function classifyServerError(err: unknown): {
  stage: 'action_missing' | 'stale_suspected' | 'exception';
  code: string;
} {
  const classified = classifyError(err);
  if (classified.code === 'stale_deployment_action_missing') {
    return { stage: 'action_missing', code: 'stale_deployment_action_missing' };
  }
  if (classified.code === 'unsupported_server_action_version') {
    return { stage: 'stale_suspected', code: 'unsupported_server_action_version' };
  }
  return { stage: 'exception', code: classified.code };
}

export type ClientErrorSource =
  | 'global_error'
  | 'unhandledrejection'
  | 'chunk_load'
  | 'hydration'
  | 'unsupported_version'
  | 'rendered_fallback'
  | 'retry'
  | 'recovery';

export interface ProjectedClientError {
  kind: 'error';
  stage:
    | 'exception'
    | 'rejection'
    | 'asset'
    | 'action_missing'
    | 'stale_suspected'
    | 'boundary'
    | 'recovered';
  detail: Record<string, DetailScalar>;
}

/**
 * Safe client-error event projection for error boundaries and global handlers. Only allow-listed
 * keys and codes are emitted; raw messages, stacks, action ids and DOM data stay out.
 */
export function projectClientErrorEvent(input: {
  source: ClientErrorSource;
  err?: unknown;
  unsupportedVersion?: string;
}): ProjectedClientError {
  const classified = classifyError(input.err);
  const detail: Record<string, DetailScalar> = {
    classification: classified.code,
    errorFamily: classified.errorFamily,
    digest: classified.digest,
  };
  if (input.source === 'rendered_fallback') {
    return {
      kind: 'error',
      stage: 'boundary',
      detail: { ...detail, classification: 'rendered_fallback', fallbackRendered: true },
    };
  }
  if (input.source === 'retry') {
    return {
      kind: 'error',
      stage: 'recovered',
      detail: { ...detail, classification: 'retry_attempted', retry: true },
    };
  }
  if (input.source === 'recovery') {
    return {
      kind: 'error',
      stage: 'recovered',
      detail: { ...detail, classification: 'recovered', recovered: true },
    };
  }
  if (input.source === 'unsupported_version') {
    const versionCode =
      typeof input.unsupportedVersion === 'string' &&
      !looksLikeSecret(input.unsupportedVersion) &&
      CODE_RE.test(input.unsupportedVersion)
        ? input.unsupportedVersion
        : 'unknown';
    return {
      kind: 'error',
      stage: 'stale_suspected',
      detail: {
        ...detail,
        classification: 'unsupported_server_action_version',
        unsupportedVersion: versionCode,
      },
    };
  }
  if (input.source === 'unhandledrejection') {
    const stage =
      classified.stage === 'action_missing' || classified.stage === 'stale_suspected'
        ? classified.stage
        : 'rejection';
    return { kind: 'error', stage, detail };
  }
  if (input.source === 'chunk_load') {
    return {
      kind: 'error',
      stage: 'asset',
      detail: { ...detail, classification: 'chunk_load_failed', errorFamily: 'chunk_load' },
    };
  }
  if (input.source === 'hydration') {
    return {
      kind: 'error',
      stage: 'exception',
      detail: { ...detail, classification: 'hydration_mismatch', errorFamily: 'hydration' },
    };
  }
  return {
    kind: 'error',
    stage: classified.stage === 'asset' ? 'asset' : classified.stage,
    detail,
  };
}

/** Server projection of an exception into a diagnostic fact (unscoped by default). */
export function projectExceptionFact(input: {
  service: ServiceFact['service'];
  environment: string;
  build: string;
  err: unknown;
  occurredAtMs?: number;
  scoped?: boolean;
  tenantId?: string;
  organizationId?: string;
  actorId?: string;
  orgKind?: ServiceFact['orgKind'];
  partyId?: string;
  requestId?: string;
  traceId?: string;
  spanId?: string;
  action?: string;
  route?: string;
  durationMs?: number;
  detail?: Record<string, DetailScalar>;
}): ServiceFactDraft {
  const classified = classifyError(input.err);
  const draft: ServiceFactDraft = {
    environment: input.environment,
    service: input.service,
    build: input.build,
    occurredAtMs: input.occurredAtMs ?? Date.now(),
    scoped: input.scoped ?? false,
    kind: 'error',
    stage: classified.stage,
    result: 'failure',
    detail: {
      ...(input.detail ?? {}),
      classification: classified.code,
      errorFamily: classified.errorFamily,
      digest: classified.digest,
    },
  };
  if (input.tenantId !== undefined) draft.tenantId = input.tenantId;
  if (input.organizationId !== undefined) draft.organizationId = input.organizationId;
  if (input.actorId !== undefined) draft.actorId = input.actorId;
  if (input.orgKind !== undefined) draft.orgKind = input.orgKind;
  if (input.partyId !== undefined) draft.partyId = input.partyId;
  if (input.requestId !== undefined) draft.requestId = input.requestId;
  if (input.traceId !== undefined) draft.traceId = input.traceId;
  if (input.spanId !== undefined) draft.spanId = input.spanId;
  if (input.action !== undefined) draft.action = input.action;
  if (input.route !== undefined) draft.route = input.route;
  if (input.durationMs !== undefined) draft.durationMs = input.durationMs;
  return draft;
}

/** Trusted startup release marker (never includes credentials or Server Action ids). */
export function projectReleaseMarker(input: {
  service: ServiceFact['service'];
  environment: string;
  build: string;
  occurredAtMs?: number;
  webBuild?: string;
  apiBuild?: string;
  workerBuild?: string;
  profile?: string;
  gitSha?: string;
}): ServiceFactDraft {
  const detail: Record<string, DetailScalar> = {
    marker: 'release',
    releaseMarker: true,
  };
  if (input.webBuild !== undefined) detail.webBuild = input.webBuild;
  if (input.apiBuild !== undefined) detail.apiBuild = input.apiBuild;
  if (input.workerBuild !== undefined) detail.workerBuild = input.workerBuild;
  if (input.profile !== undefined) detail.profile = input.profile;
  if (input.gitSha !== undefined) detail.gitSha = input.gitSha;
  return {
    environment: input.environment,
    service: input.service,
    build: input.build,
    occurredAtMs: input.occurredAtMs ?? Date.now(),
    scoped: false,
    kind: 'page',
    stage: 'document',
    result: 'info',
    detail,
  };
}

export interface ReleaseManifest {
  build?: string;
  webBuild?: string;
  apiBuild?: string;
  workerBuild?: string;
  profile?: string;
  gitSha?: string;
}

function cleanManifestField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.length === 0 || value.length > ACTIVITY_MAX_CODE_BYTES) return undefined;
  if (looksLikeSecret(value) || !CODE_RE.test(value)) return undefined;
  return value;
}

/** Parses a build-generated release manifest, dropping any non-code or secret-shaped field. */
export function parseReleaseManifest(raw: unknown): ReleaseManifest | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const manifest: ReleaseManifest = {};
  const build = cleanManifestField(r['build']);
  const webBuild = cleanManifestField(r['webBuild']);
  const apiBuild = cleanManifestField(r['apiBuild']);
  const workerBuild = cleanManifestField(r['workerBuild']);
  const profile = cleanManifestField(r['profile']);
  const gitSha = cleanManifestField(r['gitSha']);
  if (build !== undefined) manifest.build = build;
  if (webBuild !== undefined) manifest.webBuild = webBuild;
  if (apiBuild !== undefined) manifest.apiBuild = apiBuild;
  if (workerBuild !== undefined) manifest.workerBuild = workerBuild;
  if (profile !== undefined) manifest.profile = profile;
  if (gitSha !== undefined) manifest.gitSha = gitSha;
  return Object.keys(manifest).length > 0 ? manifest : null;
}

function sanitizeCode(value: unknown, fallback: string): { value: string; scrubbed: number } {
  if (typeof value !== 'string' || value.length === 0) return { value: fallback, scrubbed: 1 };
  if (looksLikeSecret(value)) return { value: REDACTED_MARKER, scrubbed: 1 };
  if (!CODE_RE.test(value)) return { value: fallback, scrubbed: 1 };
  return { value, scrubbed: 0 };
}

function sanitizeOptionalCode(value: unknown): { value?: string; scrubbed: number } {
  if (value === undefined || value === null) return { scrubbed: 0 };
  if (typeof value !== 'string') return { scrubbed: 1 };
  if (looksLikeSecret(value)) return { value: REDACTED_MARKER, scrubbed: 1 };
  if (!CODE_RE.test(value)) return { scrubbed: 1 };
  return { value, scrubbed: 0 };
}

function sanitizeUuid(
  value: unknown,
  versionFourOnly: boolean,
): { value?: string; scrubbed: number } {
  if (value === undefined || value === null) return { scrubbed: 0 };
  if (typeof value !== 'string') return { scrubbed: 1 };
  if (looksLikeSecret(value)) return { scrubbed: 1 };
  const re = versionFourOnly ? UUID_V4_RE : UUID_RE;
  if (!re.test(value)) return { scrubbed: 1 };
  return { value, scrubbed: 0 };
}

function isDetailScalar(value: unknown): value is DetailScalar {
  if (typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return true;
  return false;
}

function sanitizeScalar(value: DetailScalar): DetailScalar {
  if (typeof value === 'string') {
    const cleaned = scrubSecretShape(value).value;
    return typeof cleaned === 'string' ? cleaned.slice(0, MAX_DETAIL_STRING) : REDACTED_MARKER;
  }
  return value;
}

function sanitizeDetail(
  raw: unknown,
  kind: ActivityKind,
): { value: Record<string, DetailValue>; scrubbed: number } {
  let scrubbed = 0;
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return { value: {}, scrubbed: 0 };
  }
  const scrubResult = scrubSecretShape(raw);
  scrubbed += scrubResult.scrubbedCount;
  const source =
    scrubResult.value !== null &&
    typeof scrubResult.value === 'object' &&
    !Array.isArray(scrubResult.value)
      ? (scrubResult.value as Record<string, unknown>)
      : {};
  const allowedKeys = ALLOWED_DETAIL_KEYS_BY_KIND.get(kind);
  if (!allowedKeys) return { value: {}, scrubbed: Object.keys(source).length };
  const out: Record<string, DetailValue> = {};
  let count = 0;
  for (const [key, value] of Object.entries(source)) {
    if (count >= MAX_DETAIL_KEYS) break;
    if (!allowedKeys.has(key) || !isDetailScalar(value)) {
      scrubbed += 1;
      continue;
    }
    const scalar = sanitizeScalar(value);
    if (typeof value === 'string' && scalar !== value) scrubbed += 1;
    out[key] = scalar;
    count += 1;
  }
  return { value: out, scrubbed };
}

/**
 * Scrubs every field (route, stage, build, identifiers and detail) before a service fact enters
 * the queue. Secret-shaped values become `[REDACTED-SECRET]` where the field is a code; UUID
 * fields that are secret-shaped or malformed are dropped so the fact stays schema-valid.
 */
export function sanitizeServiceFact(draft: ServiceFactDraft): SanitizedServiceFact {
  let scrubbed = 0;

  let eventId: string;
  if (draft.sourceEventId === undefined) {
    eventId = randomUUID();
  } else {
    const sourceEventId = sanitizeUuid(draft.sourceEventId, true);
    if (sourceEventId.value !== undefined) {
      eventId = sourceEventId.value;
    } else {
      scrubbed += 1;
      eventId = randomUUID();
    }
  }

  const environment = sanitizeCode(draft.environment, 'unknown');
  scrubbed += environment.scrubbed;
  const build = sanitizeCode(draft.build, 'unknown');
  scrubbed += build.scrubbed;
  const stage = sanitizeCode(draft.stage, 'unknown');
  scrubbed += stage.scrubbed;

  const service = (SERVICES as readonly string[]).includes(draft.service) ? draft.service : 'api';
  if (service !== draft.service) scrubbed += 1;
  const kind = (ACTIVITY_KINDS as readonly string[]).includes(draft.kind) ? draft.kind : 'error';
  if (kind !== draft.kind) scrubbed += 1;
  const result = (RESULTS as readonly string[]).includes(draft.result) ? draft.result : 'info';
  if (result !== draft.result) scrubbed += 1;

  let occurredAtMs =
    typeof draft.occurredAtMs === 'number' &&
    Number.isFinite(draft.occurredAtMs) &&
    draft.occurredAtMs >= 0
      ? Math.trunc(draft.occurredAtMs)
      : Date.now();
  if (occurredAtMs !== draft.occurredAtMs && draft.occurredAtMs !== undefined) scrubbed += 1;
  if (occurredAtMs > Number.MAX_SAFE_INTEGER) occurredAtMs = Date.now();

  const route = sanitizeOptionalCode(draft.route);
  scrubbed += route.scrubbed;
  const requestId = sanitizeOptionalCode(draft.requestId);
  scrubbed += requestId.scrubbed;
  const traceId = sanitizeOptionalCode(draft.traceId);
  scrubbed += traceId.scrubbed;
  const spanId = sanitizeOptionalCode(draft.spanId);
  scrubbed += spanId.scrubbed;
  const action = sanitizeUuid(draft.action ?? undefined, true);
  scrubbed += action.scrubbed;
  const tenantId = sanitizeUuid(draft.tenantId ?? undefined, false);
  const organizationId = sanitizeUuid(draft.organizationId ?? undefined, false);
  const actorId = sanitizeUuid(draft.actorId ?? undefined, false);
  const partyId = sanitizeUuid(draft.partyId ?? undefined, false);
  scrubbed += tenantId.scrubbed + organizationId.scrubbed + actorId.scrubbed + partyId.scrubbed;

  let scoped =
    draft.scoped === true &&
    tenantId.value !== undefined &&
    organizationId.value !== undefined &&
    actorId.value !== undefined;
  if (draft.scoped === true && !scoped) scrubbed += 1;
  if (draft.scoped !== true) scoped = false;

  const detail = sanitizeDetail(draft.detail, kind);
  scrubbed += detail.scrubbed;

  const fact: ServiceFact = {
    v: 1,
    sourceEventId: eventId,
    environment: environment.value,
    service,
    build: build.value,
    occurredAtMs,
    scoped,
    kind,
    stage: stage.value,
    result,
    detail: detail.value,
  };
  if (route.value !== undefined) fact.route = route.value;
  if (requestId.value !== undefined) fact.requestId = requestId.value;
  if (traceId.value !== undefined) fact.traceId = traceId.value;
  if (spanId.value !== undefined) fact.spanId = spanId.value;
  if (action.value !== undefined) fact.action = action.value;
  if (draft.durationMs !== undefined) {
    if (
      typeof draft.durationMs === 'number' &&
      Number.isFinite(draft.durationMs) &&
      draft.durationMs >= 0 &&
      draft.durationMs <= ACTIVITY_MAX_DURATION_MS
    ) {
      fact.durationMs = draft.durationMs;
    } else {
      scrubbed += 1;
    }
  }
  if (scoped) {
    if (tenantId.value !== undefined) fact.tenantId = tenantId.value;
    if (organizationId.value !== undefined) fact.organizationId = organizationId.value;
    if (actorId.value !== undefined) fact.actorId = actorId.value;
    if (partyId.value !== undefined) fact.partyId = partyId.value;
    if (draft.orgKind !== undefined && (ORG_KINDS as readonly string[]).includes(draft.orgKind)) {
      fact.orgKind = draft.orgKind;
    }
  }
  return { fact, scrubbed };
}

export function readReleaseManifest(contents: string): ReleaseManifest | null {
  if (contents.length > 4096) return null;
  try {
    return parseReleaseManifest(JSON.parse(contents) as unknown);
  } catch {
    return null;
  }
}
