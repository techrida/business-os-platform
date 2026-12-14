import 'server-only';

import {
  AttendanceCheckinDtoSchema,
  AttendanceConsentStateDtoSchema,
  AttendanceTodayDtoSchema,
  type AttachCheckinPhotoBody,
  type AttendanceCheckinDto,
  type AttendanceConsentStateDto,
  type AttendanceTodayDto,
  type CreateCheckinBody,
  type AcceptConsentBody,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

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
    /* Keep a non-JSON response as text for the API error. */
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

function seg(id: string): string {
  if (id === '.' || id === '..') throw new ApiError(404, 'Invalid path segment');
  return encodeURIComponent(id);
}

function json(method: string, body?: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

export function getAttendanceConsent(session: Session): Promise<AttendanceConsentStateDto> {
  return call(session, '/v1/attendance/consent', AttendanceConsentStateDtoSchema);
}

export function acceptAttendanceConsent(
  session: Session,
  body: AcceptConsentBody,
): Promise<AttendanceConsentStateDto> {
  return call(
    session,
    '/v1/attendance/consent/accept',
    AttendanceConsentStateDtoSchema,
    json('POST', body),
  );
}

export function withdrawAttendanceConsent(session: Session): Promise<AttendanceConsentStateDto> {
  return call(session, '/v1/attendance/consent/withdraw', AttendanceConsentStateDtoSchema, {
    method: 'POST',
  });
}

export function createCheckin(
  session: Session,
  body: CreateCheckinBody,
  idempotencyKey: string,
): Promise<AttendanceCheckinDto> {
  return call(
    session,
    '/v1/attendance/checkins',
    AttendanceCheckinDtoSchema,
    json('POST', body, { 'idempotency-key': idempotencyKey }),
  );
}

export function attachCheckinPhoto(
  session: Session,
  id: string,
  body: AttachCheckinPhotoBody,
): Promise<AttendanceCheckinDto> {
  return call(
    session,
    `/v1/attendance/checkins/${seg(id)}/photo`,
    AttendanceCheckinDtoSchema,
    json('POST', body),
  );
}

export function getAttendanceToday(session: Session): Promise<AttendanceTodayDto> {
  return call(session, '/v1/attendance/today', AttendanceTodayDtoSchema);
}
