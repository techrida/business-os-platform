import 'server-only';

import {
  ShiftAssignmentDtoSchema,
  ShiftDtoSchema,
  type CreateShiftAssignmentBody,
  type CreateShiftBody,
  type ListShiftAssignmentsQuery,
  type ShiftAssignmentDto,
  type ShiftDto,
  type UpdateShiftAssignmentBody,
  type UpdateShiftBody,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import { seg } from './api-call';
import type { Session } from './session';

// The workspace's client of `/v1/attendance/shifts` and `/v1/attendance/shift-assignments` (P7 unit H19). These
// routes take no Idempotency-Key.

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
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

export function listShifts(session: Session): Promise<ShiftDto[]> {
  return call(session, '/v1/attendance/shifts', z.array(ShiftDtoSchema));
}

export function createShift(session: Session, body: CreateShiftBody): Promise<ShiftDto> {
  return call(session, '/v1/attendance/shifts', ShiftDtoSchema, json('POST', body));
}

export function updateShift(
  session: Session,
  id: string,
  body: UpdateShiftBody,
): Promise<ShiftDto> {
  return call(session, `/v1/attendance/shifts/${seg(id)}`, ShiftDtoSchema, json('PATCH', body));
}

export function listShiftAssignments(
  session: Session,
  query?: ListShiftAssignmentsQuery,
): Promise<ShiftAssignmentDto[]> {
  const search = query?.employeeId ? `?employeeId=${encodeURIComponent(query.employeeId)}` : '';
  return call(
    session,
    `/v1/attendance/shift-assignments${search}`,
    z.array(ShiftAssignmentDtoSchema),
  );
}

export function createShiftAssignment(
  session: Session,
  body: CreateShiftAssignmentBody,
): Promise<ShiftAssignmentDto> {
  return call(
    session,
    '/v1/attendance/shift-assignments',
    ShiftAssignmentDtoSchema,
    json('POST', body),
  );
}

export function updateShiftAssignment(
  session: Session,
  id: string,
  body: UpdateShiftAssignmentBody,
): Promise<ShiftAssignmentDto> {
  return call(
    session,
    `/v1/attendance/shift-assignments/${seg(id)}`,
    ShiftAssignmentDtoSchema,
    json('PATCH', body),
  );
}
