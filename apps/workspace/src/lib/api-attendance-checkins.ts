import 'server-only';

import {
  AcceptConsentBodySchema,
  AttendanceCheckinDtoSchema,
  AttendanceConsentStateDtoSchema,
  AttendanceTodayDtoSchema,
  type AcceptConsentBody,
  type AttachCheckinPhotoBody,
  type AttendanceCheckinDto,
  type AttendanceConsentStateDto,
  type AttendanceTodayDto,
  type CreateCheckinBody,
  CreateCheckinBodySchema,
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

export function getAttendanceConsent(_session: Session): Promise<AttendanceConsentStateDto> {
  throw new Error('not implemented');
}

export function acceptAttendanceConsent(
  _session: Session,
  _body: AcceptConsentBody,
): Promise<AttendanceConsentStateDto> {
  void AcceptConsentBodySchema;
  throw new Error('not implemented');
}

export function withdrawAttendanceConsent(_session: Session): Promise<AttendanceConsentStateDto> {
  throw new Error('not implemented');
}

export function createCheckin(
  _session: Session,
  _body: CreateCheckinBody,
  _idempotencyKey: string,
): Promise<AttendanceCheckinDto> {
  void CreateCheckinBodySchema;
  throw new Error('not implemented');
}

export function attachCheckinPhoto(
  _session: Session,
  _id: string,
  _body: AttachCheckinPhotoBody,
): Promise<AttendanceCheckinDto> {
  throw new Error('not implemented');
}

export function getAttendanceToday(_session: Session): Promise<AttendanceTodayDto> {
  void AttendanceCheckinDtoSchema;
  void AttendanceConsentStateDtoSchema;
  void AttendanceTodayDtoSchema;
  void call;
  void seg;
  void json;
  throw new Error('not implemented');
}
