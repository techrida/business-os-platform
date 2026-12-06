import 'server-only';

// Server-only calls to the audit routes (Settings > Audit log). Same rules as api-admin.ts: the user's session goes
// with every call and every answer is parsed with Zod, so a drifting API shape fails here (502) instead of rendering
// garbage.
import type { AuditEventDto, AuditExportRequest, AuditPageDto } from '@bos/contracts';

import type { Session } from './session';

/** Filters of `GET /v1/audit`. `from` and `to` are ISO instants with an offset. */
export interface AuditListFilters {
  entityType?: string;
  entityId?: string;
  actorId?: string;
  action?: string;
  from?: string;
  to?: string;
  /** The `nextCursor` of the previous page, sent back unchanged (R-39). */
  cursor?: string;
  limit: number;
}

/** One page, newest first. `nextCursor` may be set while `items` is empty: follow it. */
export function listAuditEvents(_session: Session, _filters: AuditListFilters): Promise<AuditPageDto> {
  throw new Error('not implemented');
}

/** `null` when the API answers 404 (missing, or withheld from this person). */
export function getAuditEvent(_session: Session, _id: string): Promise<AuditEventDto | null> {
  throw new Error('not implemented');
}

export function listAuditActions(_session: Session): Promise<string[]> {
  throw new Error('not implemented');
}

/** The API's own response, so the caller can stream the body. Throws `ApiError` when not ok. */
export function exportAuditCsv(_session: Session, _request: AuditExportRequest): Promise<Response> {
  throw new Error('not implemented');
}
