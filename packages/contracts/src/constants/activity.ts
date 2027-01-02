// Pure browser-safe constants and types for Business OS testing diagnostics (Contract v1).
// Browser code imports from `@bos/contracts/constants` or this module directly — never Zod.

export const ACTIVITY_CONTRACT_VERSION = 1 as const;

export const ACTIVITY_MODES = ['off', 'structured', 'synthetic'] as const;
export type ActivityMode = (typeof ACTIVITY_MODES)[number];

export const ACTIVITY_SURFACES = ['workspace', 'portal'] as const;
export type ActivitySurface = (typeof ACTIVITY_SURFACES)[number];

export const ACTIVITY_KINDS = [
  'page',
  'control',
  'selection',
  'dialog',
  'form',
  'validation',
  'request',
  'permission',
  'file',
  'job',
  'error',
  'result',
  'vital',
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const ACTIVITY_SOURCES = [
  'pointer',
  'touch',
  'keyboard',
  'assistive_or_unknown',
  'program',
] as const;
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

export const ACTIVITY_STAGES_BY_KIND = {
  page: ['document', 'start', 'commit', 'ready', 'cancel', 'replace', 'restore', 'hidden', 'exit'],
  control: ['activate', 'blocked', 'toggle', 'command', 'no_effect'],
  selection: ['search_start', 'results', 'choose', 'clear'],
  dialog: ['open', 'confirm', 'dismiss'],
  form: ['begin', 'change', 'blur', 'submit', 'abandon', 'restored', 'saved'],
  validation: ['invalid'],
  request: ['start', 'response', 'aborted', 'timeout', 'failed'],
  permission: ['allowed', 'denied'],
  file: ['upload', 'download', 'preview', 'transfer', 'aborted', 'timeout', 'failed'],
  job: ['queued', 'completed', 'failed', 'timeout'],
  error: [
    'boundary',
    'exception',
    'rejection',
    'asset',
    'action_missing',
    'stale_suspected',
    'recovered',
  ],
  result: ['success', 'failure', 'unknown', 'visible'],
  vital: ['metric'],
} as const satisfies Record<ActivityKind, readonly string[]>;

export type ActivityStage<K extends ActivityKind = ActivityKind> =
  (typeof ACTIVITY_STAGES_BY_KIND)[K][number];

export const ACTIVITY_LOSS_CODES = [
  'queue_overflow',
  'payload_too_large',
  'offline',
  'rate_limited',
  'lease_expired',
  'schema_rejected',
  'context_mismatch',
  'unauthorized',
  'network_error',
  'unflushed_exit',
  'storage_unavailable',
  'secret_scrubbed',
] as const;
export type ActivityLossCode = (typeof ACTIVITY_LOSS_CODES)[number];

export const ACTIVITY_VITAL_NAMES = ['LCP', 'INP', 'CLS', 'FCP', 'TTFB'] as const;
export type ActivityVitalName = (typeof ACTIVITY_VITAL_NAMES)[number];

/** Hard wire limits (Contract v1). */
export const ACTIVITY_MAX_EVENT_BYTES = 768;
export const ACTIVITY_MAX_EVENTS_PER_BATCH = 24;
export const ACTIVITY_MAX_LOSS_RANGES = 8;
export const ACTIVITY_MAX_BATCH_BYTES = 12_288;
export const ACTIVITY_MAX_ENVELOPE_BYTES = 15_360;
export const ACTIVITY_MAX_DURATION_MS = 86_400_000;
export const ACTIVITY_MAX_CODE_BYTES = 64;

/** Lease, flush, and retry constants. */
export const ACTIVITY_LEASE_MAX_SECONDS = 60;
export const ACTIVITY_POLICY_CACHE_MS = 5_000;
export const ACTIVITY_NONCE_TTL_SECONDS = 60;
export const ACTIVITY_DEFAULT_FLUSH_EVENTS = 12;
export const ACTIVITY_DEFAULT_FLUSH_MS = 5_000;
export const ACTIVITY_QUEUE_MAX_EVENTS = 128;
export const ACTIVITY_QUEUE_MAX_BYTES = 65_536;
export const ACTIVITY_IDLE_TIMEOUT_MS = 1_500;
export const ACTIVITY_FALLBACK_TIMER_MS = 250;
export const ACTIVITY_RETRY_BACKOFF_MS = [1_000, 3_000, 9_000] as const;
export const ACTIVITY_MAX_DELAY_MS = 60_000;

/** Service writer bounds (per process). */
export const ACTIVITY_SERVICE_QUEUE_MAX_FACTS = 512;
export const ACTIVITY_SERVICE_QUEUE_MAX_BYTES = 524_288;
export const ACTIVITY_SERVICE_FLUSH_BATCH = 50;
export const ACTIVITY_SERVICE_FLUSH_MS = 1_000;
export const ACTIVITY_SERVICE_SHUTDOWN_DEADLINE_MS = 2_000;

/** Approved governance defaults (2027-01-02). */
export const ACTIVITY_HARD_END_UTC = '2027-01-31T23:59:00.000Z';
export const ACTIVITY_MAX_ACTIVATION_LEASE_DAYS = 7;
export const ACTIVITY_RETENTION_DAYS = {
  productionMetadata: 7,
  demoMetadata: 7,
  syntheticValues: 1,
  syntheticMetadata: 7,
} as const;

/** Nominal per-tab, per-user and per-tenant ingest rate limits. */
export const ACTIVITY_RATE_LIMITS = {
  tabPerMinute: 30,
  tabBurst: 10,
  userPerMinute: 120,
  tenantPerMinute: 2_400,
} as const;

/** Admin query & export caps. */
export const ACTIVITY_QUERY_DEFAULT_LIMIT = 50;
export const ACTIVITY_QUERY_MAX_LIMIT = 100;
export const ACTIVITY_QUERY_MAX_WINDOW_MS = 86_400_000;
export const ACTIVITY_EXPORT_MAX_ROWS = 5_000;
export const ACTIVITY_EXPORT_MAX_BYTES = 5 * 1024 * 1024;

/** Valkey key helpers for diagnostics policy, kill switch, leases, nonces and rate limits. */
export const DIAG_POLICY_PREFIX = 'bos:diag:policy:';
export const DIAG_DISABLE_KEY = 'bos:diag:policy:disabled';
export const DIAG_POLICY_KEY = (env: string, surface: ActivitySurface): string =>
  `${DIAG_POLICY_PREFIX}${env}:${surface}`;
export const DIAG_LEASE_KEY = (alias: string): string => `bos:diag:lease:${alias}`;
export const DIAG_NONCE_KEY = (service: string, nonce: string): string =>
  `bos:diag:nonce:${service}:${nonce}`;
export const DIAG_RL_KEY = (
  appPrefix: 'ws' | 'pt',
  bucket: 'tab' | 'user' | 'tenant',
  id: string,
): string => `${appPrefix}:diag:rl:${bucket}:${id}`;

/**
 * Non-secret business field names permitted when user `telemetryOptIn` is enabled
 * (or in `synthetic` mode). Credentials, passwords, tokens, cookies, auth headers,
 * PEM blocks and secret-shaped strings are always scrubbed before queueing/storage.
 */
export const ACTIVITY_SAFE_BUSINESS_FIELDS = [
  'lead.title',
  'lead.companyName',
  'lead.source',
  'lead.stage',
  'opportunity.title',
  'opportunity.stage',
  'quotation.number',
  'quotation.status',
  'quotation.amount',
  'quotation.currency',
  'invoice.number',
  'invoice.status',
  'invoice.amount',
  'invoice.dueDate',
  'project.name',
  'project.status',
  'rfq.number',
  'rfq.status',
  'receipt.number',
  'delivery.number',
  'form.field',
  'form.errorCode',
] as const;
export type ActivityBusinessField = (typeof ACTIVITY_SAFE_BUSINESS_FIELDS)[number];

/** Bounded business value size (UTF-16 code units). */
export const ACTIVITY_MAX_BUSINESS_VALUE_CHARS = 256;

/** Safe special route codes for unknown/ unmapped paths and service projections. */
export const ACTIVITY_SPECIAL_ROUTE_CODES = ['unmapped', 'unknown', 'service.unknown'] as const;

export const ACTIVITY_ERROR_CLASSIFICATIONS = [
  'stale_deployment_action_missing',
  'unhandled_rejection',
  'exception',
  'unsupported_server_action_version',
  'chunk_load_failed',
  'hydration_mismatch',
  'request_timeout',
  'request_aborted',
  'network_error',
  'api_error',
  'api_server_error',
  'api_client_error',
  'boundary_error',
  'rendered_fallback',
  'retry_attempted',
  'recovered',
  'exception_type_error',
  'exception_range_error',
  'exception_syntax_error',
  'exception_reference_error',
  'exception_uri_error',
  'exception_eval_error',
  'exception_unknown',
] as const;

export const ACTIVITY_ERROR_FAMILIES = [
  'server_action_missing',
  'server_action_version',
  'chunk_load',
  'hydration',
  'timeout',
  'aborted',
  'api_error',
  'network',
  'type_error',
  'range_error',
  'syntax_error',
  'reference_error',
  'uri_error',
  'eval_error',
  'exception',
  'unknown',
] as const;

export const ACTIVITY_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export const ACTIVITY_NAVIGATIONS = [
  'initial',
  'push',
  'replace',
  'back',
  'forward',
  'restore',
  'hidden',
] as const;
export const ACTIVITY_SIDES = ['client', 'server'] as const;
export const ACTIVITY_CAUSES = [
  'confirm',
  'cancel',
  'escape',
  'outside',
  'submit',
  'click',
  'keyboard',
  'program',
  'unknown',
] as const;
export const ACTIVITY_FILE_TYPES = [
  'pdf',
  'image',
  'document',
  'spreadsheet',
  'archive',
  'audio',
  'video',
  'text',
  'other',
  'unknown',
] as const;
export const ACTIVITY_SIZE_BUCKETS = [
  'empty',
  'lt_1kb',
  '1kb_100kb',
  '100kb_1mb',
  '1mb_10mb',
  'gt_10mb',
  'unknown',
] as const;
export const ACTIVITY_SCAN_RESULTS = [
  'clean',
  'infected',
  'pending',
  'failed',
  'skipped',
  'unknown',
] as const;
export const ACTIVITY_UNITS = ['ms', 'score', 'count'] as const;
export const ACTIVITY_CHOICE_TYPES = ['single', 'multi', 'boolean', 'enum', 'none'] as const;
export const ACTIVITY_MARKERS = ['release'] as const;

/** Facts permitted in `detail`, bounded per event kind. Unknown keys/values are rejected. */
export const ACTIVITY_COMMON_DETAIL_KEYS = [
  'route',
  'code',
  'index',
  'changed',
  'cleared',
  'duplicate',
  'search',
  'record',
  'family',
  'trigger',
  'outcome',
  'size',
  'bucket',
  'scan',
  ...ACTIVITY_SAFE_BUSINESS_FIELDS,
] as const;

export const ACTIVITY_DETAIL_KEYS_BY_KIND = {
  page: [
    'from',
    'to',
    'navigation',
    'filterKey',
    'filterState',
    'paintMs',
    'releaseMismatch',
    'committed',
    'count',
    'marker',
    'releaseMarker',
    'webBuild',
    'apiBuild',
    'workerBuild',
    'profile',
    'gitSha',
  ],
  control: [
    'component',
    'region',
    'enabled',
    'checked',
    'ctrl',
    'alt',
    'shift',
    'meta',
    'choiceType',
    'selectedIndex',
    'dirty',
    'reason',
    'field',
    'value',
    'before',
    'after',
  ],
  selection: [
    'field',
    'value',
    'before',
    'after',
    'choice',
    'choiceType',
    'resultCount',
    'selectedIndex',
    'count',
    'previous',
    'next',
    'cause',
  ],
  dialog: ['cause', 'resultCount', 'committed', 'field', 'value', 'before', 'after'],
  form: [
    'field',
    'value',
    'before',
    'after',
    'edit',
    'dirtyCount',
    'dirty',
    'rule',
    'side',
    'reason',
    'errorCode',
    'count',
  ],
  validation: ['field', 'value', 'rule', 'side', 'errorCode', 'reason', 'count'],
  request: ['method', 'operation', 'status', 'retry', 'reason', 'committed', 'count'],
  permission: ['permission', 'reason', 'count'],
  file: ['operation', 'fileType', 'sizeBucket', 'scanResult', 'progress', 'reason', 'count'],
  job: ['operation', 'reason', 'count', 'retry', 'progress'],
  error: [
    'classification',
    'errorFamily',
    'digest',
    'lineno',
    'colno',
    'frame',
    'reference',
    'reason',
    'status',
    'errorCode',
    'component',
    'unsupportedVersion',
    'fallbackRendered',
    'retry',
    'recovered',
  ],
  result: [
    'committed',
    'visible',
    'reason',
    'status',
    'operation',
    'field',
    'value',
    'before',
    'after',
    'count',
  ],
  vital: ['metric', 'unit', 'metricValue'],
} as const satisfies Record<ActivityKind, readonly string[]>;
