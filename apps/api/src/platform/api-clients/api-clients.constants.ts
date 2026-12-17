// Names of the API clients unit (X-S08): the expiry job, the machine user name, request windows and Valkey keys.
export const API_CLIENTS_EXPIRY_QUEUE = 'api-clients.expiry';
export const API_CLIENTS_EXPIRY_SWEEP_JOB = 'api-clients.expiry.sweep';
export const API_CLIENTS_EXPIRY_EVERY_MS = 3_600_000;
/** ZITADEL user name of a machine: this prefix plus the api_clients id. */
export const MACHINE_USERNAME_PREFIX = 'bos-api-';
/** Only a canonical UUID can follow the prefix: API client ids are generated with randomUUID(). */
export const MACHINE_USERNAME_PATTERN = /^bos-api-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const RATE_MINUTE_WINDOW_S = 60;
export const RATE_DAY_WINDOW_S = 86_400;
export const LAST_USED_WRITE_INTERVAL_MS = 60_000;
export const API_CLIENTS_LOOKUP_ACTOR = 'api-clients.lookup';
export const API_CLIENTS_USE_ACTOR = 'api-clients.use';
/** Injection token: the permission keys a client may be given. Default PUBLIC_API_PERMISSIONS keys; tests inject their own. */
export const PUBLIC_API_PERMISSION_KEYS = Symbol('PUBLIC_API_PERMISSION_KEYS');
/** Valkey keys (names/platform/api.md 4g). */
export const rateMinuteKey = (tenantId: string, apiClientId: string): string =>
  `t:${tenantId}:api-rl:${apiClientId}:m`;
export const rateDayKey = (tenantId: string, apiClientId: string): string =>
  `t:${tenantId}:api-rl:${apiClientId}:d`;
export const uploadDayKey = (tenantId: string, organizationId: string): string =>
  `t:${tenantId}:o:${organizationId}:upload-mb:d`;
