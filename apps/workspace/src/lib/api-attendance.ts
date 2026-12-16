import 'server-only';

import {
  AttendanceDayDetailDtoSchema,
  AttendanceDayDtoSchema,
  AttendanceExceptionDtoSchema,
  RecalculateAttendanceResultSchema,
  type AttendanceDayDetailDto,
  type AttendanceDayDto,
  type AttendanceExceptionDto,
  type AttendanceExceptionKind,
  type ListAttendanceDaysQuery,
  type RecalculateAttendanceBody,
  type RecalculateAttendanceResult,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import { seg } from './api-call';
import type { Session } from './session';

export type AttendanceDaysQuery = { from: string; to: string } & Partial<
  Omit<ListAttendanceDaysQuery, 'from' | 'to'>
>;

export const ATTENDANCE_REGISTER_MAX_PAGES = 10;

async function send(
  session: Session,
  path: string,
  init?: RequestInit,
): Promise<{ res: Response; body: unknown }> {
  const res = await apiFetch(session, path, init);
  const text = await res.text();
  let body: unknown = text || undefined;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    /* Keep a non-JSON error body as text. */
  }
  if (!res.ok) {
    const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  }
  return { res, body };
}

async function call<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const { body } = await send(session, path, init);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const label = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  return parsed.data;
}

function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export async function listAttendanceDays(
  session: Session,
  query: AttendanceDaysQuery,
): Promise<{ items: AttendanceDayDto[]; total: number }> {
  const params = new URLSearchParams();
  params.set('from', query.from);
  params.set('to', query.to);
  if (query.view !== undefined) params.set('view', query.view);
  if (query.employeeId !== undefined) params.set('employeeId', query.employeeId);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  for (const status of query.status ?? []) params.append('status', status);

  const path = `/v1/attendance/days?${params}`;
  const { res, body } = await send(session, path);
  const parsed = z.array(AttendanceDayDtoSchema).safeParse(body);
  if (!parsed.success) {
    throw new ApiError(
      502,
      'GET /v1/attendance/days returned an invalid body',
      parsed.error.issues,
    );
  }
  const header = res.headers.get('x-total-count');
  const total = header === null ? parsed.data.length : Number(header);
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new ApiError(502, 'GET /v1/attendance/days returned an invalid total');
  }
  return { items: parsed.data, total };
}

/** Every page of 500 rows, at most ATTENDANCE_REGISTER_MAX_PAGES pages. */
export async function listAllAttendanceDays(
  session: Session,
  query: Omit<AttendanceDaysQuery, 'limit' | 'offset'>,
): Promise<{ items: AttendanceDayDto[]; total: number; truncated: boolean }> {
  const items: AttendanceDayDto[] = [];
  let total = 0;
  for (let page = 0; page < ATTENDANCE_REGISTER_MAX_PAGES; page++) {
    const result = await listAttendanceDays(session, {
      ...query,
      limit: 500,
      offset: page * 500,
    });
    items.push(...result.items);
    total = result.total;
    if (items.length >= total || result.items.length === 0) break;
  }
  return { items, total, truncated: items.length < total };
}

export function getAttendanceDay(
  session: Session,
  employeeId: string,
  date: string,
): Promise<AttendanceDayDetailDto> {
  return call(
    session,
    `/v1/attendance/days/${seg(employeeId)}?date=${encodeURIComponent(date)}`,
    AttendanceDayDetailDtoSchema,
  );
}

export function listAttendanceExceptions(
  session: Session,
  query: { period: string; kind?: readonly AttendanceExceptionKind[] },
): Promise<AttendanceExceptionDto[]> {
  const params = new URLSearchParams();
  params.set('period', query.period);
  for (const kind of query.kind ?? []) params.append('kind', kind);
  return call(
    session,
    `/v1/attendance/exceptions?${params}`,
    z.array(AttendanceExceptionDtoSchema),
  );
}

export function recalculateAttendance(
  session: Session,
  body: RecalculateAttendanceBody,
): Promise<RecalculateAttendanceResult> {
  return call(
    session,
    '/v1/attendance/recalculate',
    RecalculateAttendanceResultSchema,
    json('POST', body),
  );
}
