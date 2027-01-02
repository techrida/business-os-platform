// Safe URL facets for the diagnostics timeline. Sensitive exact identifiers (actor, session, tab, party,
// trace, request, action) are never serialized here: they travel only in the POST body to the BFF.
import {
  ACTIVITY_KINDS,
  ACTIVITY_SURFACES,
  ACTIVITY_QUERY_MAX_WINDOW_MS,
  type ActivityKind,
  type ActivitySurface,
} from '@bos/contracts/constants';

import type { ActivitySearchQuery } from '@bos/contracts';
import type { RawParams } from '@/lib/list-params';

export const DIAGNOSTICS_PATH = '/settings/diagnostics';
export const DIAGNOSTICS_PAGE_SIZE = 50;

const KATHMANDU_OFFSET_MS = (5 * 60 + 45) * 60_000;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type SafeResult = 'success' | 'failure' | 'unknown' | 'info';

export interface SafeFilters {
  fromMs: number;
  toMs: number;
  surface?: ActivitySurface;
  release?: string;
  kind?: ActivityKind;
  /** Undefined means all results. The UI default is `failure`. */
  result?: SafeResult;
  route?: string;
}

export interface PrivateFilters {
  actorId: string;
  sessionAlias: string;
  tabId: string;
  partyId: string;
  traceId: string;
  requestId: string;
  actionId: string;
}

export const EMPTY_PRIVATE_FILTERS: PrivateFilters = {
  actorId: '',
  sessionAlias: '',
  tabId: '',
  partyId: '',
  traceId: '',
  requestId: '',
  actionId: '',
};

const one = (raw: string | string[] | undefined): string | undefined =>
  Array.isArray(raw) ? raw[0] : raw;

export function defaultFilters(nowMs: number = Date.now()): SafeFilters {
  return {
    fromMs: nowMs - 3_600_000,
    toMs: nowMs,
    result: 'failure',
  };
}

export function readSafeFilters(
  params: RawParams,
  nowMs: number = Date.now(),
): SafeFilters {
  const defaults = defaultFilters(nowMs);
  const fromRaw = one(params.from);
  const toRaw = one(params.to);
  const parsedFrom = fromRaw !== undefined && /^\d{1,16}$/.test(fromRaw) ? Number(fromRaw) : undefined;
  const parsedTo = toRaw !== undefined && /^\d{1,16}$/.test(toRaw) ? Number(toRaw) : undefined;
  let fromMs = parsedFrom !== undefined && Number.isSafeInteger(parsedFrom) ? parsedFrom : defaults.fromMs;
  let toMs = parsedTo !== undefined && Number.isSafeInteger(parsedTo) ? parsedTo : defaults.toMs;
  if (toMs < fromMs) {
    fromMs = defaults.fromMs;
    toMs = defaults.toMs;
  }
  if (toMs - fromMs > ACTIVITY_QUERY_MAX_WINDOW_MS) {
    fromMs = toMs - ACTIVITY_QUERY_MAX_WINDOW_MS;
  }

  const surfaceRaw = one(params.surface);
  const surface = (ACTIVITY_SURFACES as readonly string[]).includes(surfaceRaw ?? '')
    ? (surfaceRaw as ActivitySurface)
    : undefined;

  const releaseRaw = one(params.release);
  const release = releaseRaw !== undefined && CODE.test(releaseRaw) ? releaseRaw : undefined;

  const kindRaw = one(params.kind);
  const kind = (ACTIVITY_KINDS as readonly string[]).includes(kindRaw ?? '')
    ? (kindRaw as ActivityKind)
    : undefined;

  const resultRaw = one(params.result);
  let result: SafeResult | undefined = 'failure';
  if (resultRaw === 'all') result = undefined;
  else if (
    resultRaw === 'success' ||
    resultRaw === 'failure' ||
    resultRaw === 'unknown' ||
    resultRaw === 'info'
  ) {
    result = resultRaw;
  }

  const routeRaw = one(params.route);
  const route = routeRaw !== undefined && CODE.test(routeRaw) ? routeRaw : undefined;

  return {
    fromMs,
    toMs,
    ...(surface !== undefined ? { surface } : {}),
    ...(release !== undefined ? { release } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(result !== undefined ? { result } : {}),
    ...(route !== undefined ? { route } : {}),
  };
}

export function safeFiltersQuery(filters: SafeFilters): URLSearchParams {
  const params = new URLSearchParams();
  params.set('from', String(filters.fromMs));
  params.set('to', String(filters.toMs));
  if (filters.surface !== undefined) params.set('surface', filters.surface);
  if (filters.release !== undefined) params.set('release', filters.release);
  if (filters.kind !== undefined) params.set('kind', filters.kind);
  params.set('result', filters.result ?? 'all');
  if (filters.route !== undefined) params.set('route', filters.route);
  return params;
}

export function diagnosticsHref(filters: SafeFilters): string {
  const query = safeFiltersQuery(filters).toString();
  return query ? `${DIAGNOSTICS_PATH}?${query}` : DIAGNOSTICS_PATH;
}

/** First private-filter validation error, or null when every provided value is safe to send. */
export function privateFilterError(filters: PrivateFilters): string | null {
  const labels: Array<[keyof PrivateFilters, string, 'uuid' | 'code']> = [
    ['actorId', 'Actor', 'uuid'],
    ['sessionAlias', 'Session alias', 'uuid'],
    ['tabId', 'Tab', 'uuid'],
    ['partyId', 'Party', 'uuid'],
    ['actionId', 'Action', 'uuid'],
    ['traceId', 'Trace', 'code'],
    ['requestId', 'Request', 'code'],
  ];
  for (const [key, label, kind] of labels) {
    const value = filters[key].trim();
    if (value === '') continue;
    if (kind === 'uuid' ? !UUID.test(value) : !CODE.test(value)) {
      return `${label} must be a full ${kind === 'uuid' ? 'UUID' : 'bounded code (1–64 ASCII characters)'}.`;
    }
  }
  return null;
}

export function hasPrivateFilters(filters: PrivateFilters): boolean {
  const keys: readonly (keyof PrivateFilters)[] = [
    'actorId',
    'sessionAlias',
    'tabId',
    'partyId',
    'traceId',
    'requestId',
    'actionId',
  ];
  return keys.some((key) => filters[key].trim() !== '');
}

export function toSearchQuery(
  filters: SafeFilters,
  privateFilters: PrivateFilters,
  cursor?: string | null,
  limit: number = DIAGNOSTICS_PAGE_SIZE,
): ActivitySearchQuery {
  const clean = (value: string): string | undefined => {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  };
  const actorId = clean(privateFilters.actorId);
  const sessionAlias = clean(privateFilters.sessionAlias);
  const tabId = clean(privateFilters.tabId);
  const partyId = clean(privateFilters.partyId);
  const traceId = clean(privateFilters.traceId);
  const requestId = clean(privateFilters.requestId);
  const actionId = clean(privateFilters.actionId);
  return {
    fromMs: filters.fromMs,
    toMs: filters.toMs,
    limit,
    ...(filters.surface !== undefined ? { surface: filters.surface } : {}),
    ...(filters.release !== undefined ? { release: filters.release } : {}),
    ...(filters.kind !== undefined ? { kind: filters.kind } : {}),
    ...(filters.result !== undefined ? { result: filters.result } : {}),
    ...(filters.route !== undefined ? { route: filters.route } : {}),
    ...(actorId !== undefined ? { actorId } : {}),
    ...(sessionAlias !== undefined ? { sessionAlias } : {}),
    ...(tabId !== undefined ? { tabId } : {}),
    ...(partyId !== undefined ? { partyId } : {}),
    ...(traceId !== undefined ? { traceId } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(actionId !== undefined ? { actionId } : {}),
    ...(cursor ? { cursor } : {}),
  };
}

/** `YYYY-MM-DDTHH:mm` in Nepal time (UTC+05:45), the DateTimePicker's value shape. */
export function toKathmanduLocal(ms: number): string {
  return new Date(ms + KATHMANDU_OFFSET_MS).toISOString().slice(0, 16);
}

export function fromKathmanduLocal(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}:00+05:45`);
  return Number.isFinite(ms) ? ms : null;
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

export function formatSkew(occurredAt: string, receivedAt: string): string {
  const occurred = Date.parse(occurredAt);
  const received = Date.parse(receivedAt);
  if (!Number.isFinite(occurred) || !Number.isFinite(received)) return '—';
  const diff = occurred - received;
  const sign = diff > 0 ? '+' : '';
  return `${sign}${diff} ms (reported time minus server receipt)`;
}
