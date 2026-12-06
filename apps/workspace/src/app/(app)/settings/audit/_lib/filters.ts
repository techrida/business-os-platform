import type { AuditExportRequest } from '@bos/contracts';

import type { AuditListFilters } from '@/lib/api-audit';
import type { RawParams } from '@/lib/list-params';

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

export function readAuditFilters(_params: RawParams): AuditUrlFilters {
  throw new Error('not implemented');
}

export function toListFilters(_filters: AuditUrlFilters): AuditListFilters {
  throw new Error('not implemented');
}

export function toExportRequest(_filters: AuditUrlFilters): AuditExportRequest {
  throw new Error('not implemented');
}

/** `/settings/audit/export?...` with the same filters, no cursor. */
export function exportHref(_filters: AuditUrlFilters): string {
  throw new Error('not implemented');
}
