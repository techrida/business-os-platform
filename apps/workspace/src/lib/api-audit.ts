import 'server-only';

// Server-only calls to the audit routes (Settings > Audit log). Same rules as api-admin.ts: the user's session goes
// with every call and every answer is parsed with Zod, so a drifting API shape fails here (502) instead of rendering
// garbage.
import {
  AuditActionsDtoSchema,
  type AuditEventDto,
  AuditEventDtoSchema,
  type AuditExportRequest,
  type AuditPageDto,
  AuditPageDtoSchema,
} from '@bos/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from './api';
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

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    return text;
  }
}

async function call<S extends z.ZodType>(
  session: Session,
  path: string,
  schema: S,
  res?: Response,
): Promise<z.infer<S>> {
  const answer = res ?? (await apiFetch(session, path, { method: 'GET' }));
  const body = await readBody(answer);
  if (!answer.ok)
    throw new ApiError(answer.status, `GET ${path} failed with ${answer.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, `GET ${path} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

const LIST_FILTER_KEYS = [
  'entityType',
  'entityId',
  'actorId',
  'action',
  'from',
  'to',
  'cursor',
] as const;

/** One page, newest first. `nextCursor` may be set while `items` is empty: follow it. */
export function listAuditEvents(
  session: Session,
  filters: AuditListFilters,
): Promise<AuditPageDto> {
  const params = new URLSearchParams({ order: 'desc', limit: String(filters.limit) });
  for (const key of LIST_FILTER_KEYS) {
    const value = filters[key];
    if (value !== undefined) params.set(key, value);
  }
  return call(session, `/v1/audit?${params.toString()}`, AuditPageDtoSchema);
}

/** `null` when the API answers 404 (missing, or withheld from this person). */
export async function getAuditEvent(session: Session, id: string): Promise<AuditEventDto | null> {
  const path = `/v1/audit/events/${encodeURIComponent(id)}`;
  const res = await apiFetch(session, path, { method: 'GET' });
  if (res.status === 404) {
    await res.text();
    return null;
  }
  return call(session, path, AuditEventDtoSchema, res);
}

export async function listAuditActions(session: Session): Promise<string[]> {
  return (await call(session, '/v1/audit/actions', AuditActionsDtoSchema)).actions;
}

/** The API's own response, so the caller can stream the body. Throws `ApiError` when not ok. */
export async function exportAuditCsv(
  session: Session,
  request: AuditExportRequest,
): Promise<Response> {
  const res = await apiFetch(session, '/v1/audit/exports', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!res.ok) {
    throw new ApiError(
      res.status,
      `POST /v1/audit/exports failed with ${res.status}`,
      await readBody(res),
    );
  }
  return res;
}
