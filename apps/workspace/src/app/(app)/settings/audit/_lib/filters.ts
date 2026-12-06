// The audit log's URL: filters as Kathmandu days (SET/format.ts) and the API's opaque page cursor (R-39). Pure and
// server-safe, so the page, the export route and the tests read the URL the same way.
import type { AuditExportRequest } from '@bos/contracts';

import type { AuditListFilters } from '@/lib/api-audit';
import { type RawParams, readList } from '@/lib/list-params';

export const AUDIT_PATH = '/settings/audit';
/** Rows asked for per page. Whether an older page exists comes from the API's `nextCursor`, not from a count (R-39). */
export const AUDIT_PAGE_SIZE = 25;
/** How many more pages the list page reads when a page comes back empty but with a `nextCursor` (all rows withheld). */
export const AUDIT_EMPTY_PAGE_HOPS = 10;

/** The URL filters, for `readList` and `clearFiltersHref`. `cursor` is the page cursor, not a filter. */
export const AUDIT_FILTER_SPEC = {
  search: false,
  single: {
    from: /^\d{4}-\d{2}-\d{2}$/,
    to: /^\d{4}-\d{2}-\d{2}$/,
    actorId: /^\S{1,200}$/,
    action: /^\S{1,200}$/,
    entityType: /^\S{1,200}$/,
    entityId: /^\S{1,200}$/,
  },
} as const;

export interface AuditUrlFilters {
  /** YYYY-MM-DD, a Kathmandu day. */
  from?: string;
  /** YYYY-MM-DD, a Kathmandu day. */
  to?: string;
  actorId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  /** Opaque, from the API's `nextCursor`. */
  cursor?: string;
}

const CURSOR = /^[A-Za-z0-9_-]{1,40}$/;
const KATHMANDU_OFFSET = '+05:45';
const FILTER_KEYS = ['from', 'to', 'actorId', 'action', 'entityType', 'entityId'] as const;

export function readAuditFilters(params: RawParams): AuditUrlFilters {
  const { single } = readList(params, AUDIT_FILTER_SPEC);
  const filters: AuditUrlFilters = {};
  for (const key of FILTER_KEYS) {
    const value = single[key];
    if (value !== undefined) filters[key] = value;
  }
  const rawCursor = params.cursor;
  const cursor = Array.isArray(rawCursor) ? rawCursor[0] : rawCursor;
  if (cursor !== undefined && CURSOR.test(cursor)) filters.cursor = cursor;
  if (filters.from !== undefined && filters.to !== undefined && filters.from > filters.to) {
    delete filters.from;
    delete filters.to;
  }
  return filters;
}

/** The filters as the API takes them: days become Kathmandu instants, `to` up to the day's last millisecond. */
export function toExportRequest(filters: AuditUrlFilters): AuditExportRequest {
  const request: AuditExportRequest = {};
  if (filters.from !== undefined) request.from = `${filters.from}T00:00:00${KATHMANDU_OFFSET}`;
  if (filters.to !== undefined) request.to = `${filters.to}T23:59:59.999${KATHMANDU_OFFSET}`;
  for (const key of ['actorId', 'action', 'entityType', 'entityId'] as const) {
    const value = filters[key];
    if (value !== undefined) request[key] = value;
  }
  return request;
}

export function toListFilters(filters: AuditUrlFilters): AuditListFilters {
  const request = toExportRequest(filters);
  const list: Omit<AuditListFilters, 'limit'> = {};
  for (const key of FILTER_KEYS) {
    const value = request[key];
    if (value !== undefined) list[key] = value;
  }
  if (filters.cursor !== undefined) list.cursor = filters.cursor;
  return { ...list, limit: AUDIT_PAGE_SIZE };
}

/** `/settings/audit/export?...` with the same filters, no cursor. */
export function exportHref(filters: AuditUrlFilters): string {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value !== undefined) params.set(key, value);
  }
  const query = params.toString();
  return query ? `${AUDIT_PATH}/export?${query}` : `${AUDIT_PATH}/export`;
}
