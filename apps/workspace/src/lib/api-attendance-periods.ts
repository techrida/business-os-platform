import 'server-only';

import {
  AttendanceCorrectionDtoSchema,
  AttendancePeriodDtoSchema,
  type AttendanceCorrectionDto,
  type AttendancePeriodDto,
  type CreateAttendanceCorrectionBody,
  type ListAttendanceCorrectionsQuery,
  type PeopleVersionBodySchema,
  type PeriodReopenRequestBody,
  type UpdateAttendanceCorrectionBody,
} from '@bos/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from './api';
import { seg } from './api-call';
import type { Session } from './session';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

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

function write(method: string, idempotencyKey: string, body?: unknown): RequestInit {
  return {
    method,
    headers: {
      'idempotency-key': idempotencyKey,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

function totalOf(res: Response, label: string): number {
  const header = res.headers.get('x-total-count');
  if (header === null || !/^\d+$/.test(header))
    throw new ApiError(502, `${label} returned no total`);
  return Number(header);
}

export function createAttendanceCorrection(
  session: Session,
  body: CreateAttendanceCorrectionBody,
): Promise<AttendanceCorrectionDto> {
  return call(
    session,
    '/v1/attendance/corrections',
    AttendanceCorrectionDtoSchema,
    json('POST', body),
  );
}

export function updateAttendanceCorrection(
  session: Session,
  id: string,
  body: UpdateAttendanceCorrectionBody,
): Promise<AttendanceCorrectionDto> {
  return call(
    session,
    `/v1/attendance/corrections/${seg(id)}`,
    AttendanceCorrectionDtoSchema,
    json('PATCH', body),
  );
}

export function submitAttendanceCorrection(
  session: Session,
  id: string,
  body: PeopleVersionBody,
  idempotencyKey: string,
): Promise<AttendanceCorrectionDto> {
  return call(
    session,
    `/v1/attendance/corrections/${seg(id)}/submit`,
    AttendanceCorrectionDtoSchema,
    write('POST', idempotencyKey, body),
  );
}

export function cancelAttendanceCorrection(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<AttendanceCorrectionDto> {
  return call(
    session,
    `/v1/attendance/corrections/${seg(id)}/cancel`,
    AttendanceCorrectionDtoSchema,
    json('POST', body),
  );
}

export async function listAttendanceCorrections(
  session: Session,
  query: Partial<ListAttendanceCorrectionsQuery> = {},
): Promise<{ items: AttendanceCorrectionDto[]; total: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) params.append(key, String(item));
    else params.set(key, String(value));
  }
  const path = `/v1/attendance/corrections${params.size ? `?${params}` : ''}`;
  const { res, body } = await send(session, path);
  const parsed = AttendanceCorrectionDtoSchema.array().safeParse(body);
  const label = 'GET /v1/attendance/corrections';
  if (!parsed.success)
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  return { items: parsed.data, total: totalOf(res, label) };
}

export function getAttendanceCorrection(
  session: Session,
  id: string,
): Promise<AttendanceCorrectionDto> {
  return call(session, `/v1/attendance/corrections/${seg(id)}`, AttendanceCorrectionDtoSchema);
}

export function listAttendancePeriods(
  session: Session,
  query: { bsYear?: number } = {},
): Promise<AttendancePeriodDto[]> {
  const qs = query.bsYear === undefined ? '' : `?bsYear=${query.bsYear}`;
  return call(session, `/v1/attendance/periods${qs}`, AttendancePeriodDtoSchema.array());
}

export function ensureAttendancePeriods(
  session: Session,
  query: { bsYear?: number } = {},
): Promise<AttendancePeriodDto[]> {
  const body = query.bsYear === undefined ? {} : { bsYear: query.bsYear };
  return call(
    session,
    '/v1/attendance/periods/ensure',
    AttendancePeriodDtoSchema.array(),
    json('POST', body),
  );
}

export function lockAttendancePeriod(
  session: Session,
  id: string,
  body: PeopleVersionBody,
): Promise<AttendancePeriodDto> {
  return call(
    session,
    `/v1/attendance/periods/${seg(id)}/lock`,
    AttendancePeriodDtoSchema,
    json('POST', body),
  );
}

export function requestPeriodReopen(
  session: Session,
  id: string,
  body: PeriodReopenRequestBody,
  idempotencyKey: string,
): Promise<AttendancePeriodDto> {
  return call(
    session,
    `/v1/attendance/periods/${seg(id)}/reopen-request`,
    AttendancePeriodDtoSchema,
    write('POST', idempotencyKey, body),
  );
}
