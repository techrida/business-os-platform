import 'server-only';

import {
  AttendanceDeviceDtoSchema,
  AttendanceDeviceUserDtoSchema,
  AttendanceImportBatchDetailDtoSchema,
  AttendanceImportBatchDtoSchema,
  AttendanceImportErrorDtoSchema,
  UnmappedDeviceUserDtoSchema,
  type AttendanceDeviceDto,
  type AttendanceDeviceUserDto,
  type AttendanceImportBatchDetailDto,
  type AttendanceImportBatchDto,
  type AttendanceImportErrorDto,
  type AttendanceImportFormat,
  type AttendanceImportStatus,
  type CreateAttendanceDeviceBody,
  type CreateAttendanceDeviceUserBody,
  type ListAttendanceDeviceUsersQuery,
  type ResolveImportErrorBody,
  type UnmappedDeviceUserDto,
  type UpdateAttendanceDeviceBody,
  type UpdateAttendanceDeviceUserBody,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import { seg } from './api-call';
import type { Session } from './session';

// The workspace's client of the attendance device, device-user and file-import routes (P7 unit H17). Server-only:
// every call carries the user's access token. A preview upload sends the file's raw bytes; the API parses and checks
// them, and each response is parsed with the contract's schema.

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

export function listAttendanceDevices(session: Session): Promise<AttendanceDeviceDto[]> {
  return call(session, '/v1/attendance/devices', z.array(AttendanceDeviceDtoSchema));
}

export function createAttendanceDevice(
  session: Session,
  body: CreateAttendanceDeviceBody,
): Promise<AttendanceDeviceDto> {
  return call(session, '/v1/attendance/devices', AttendanceDeviceDtoSchema, json('POST', body));
}

export function updateAttendanceDevice(
  session: Session,
  id: string,
  body: UpdateAttendanceDeviceBody,
): Promise<AttendanceDeviceDto> {
  return call(
    session,
    `/v1/attendance/devices/${seg(id)}`,
    AttendanceDeviceDtoSchema,
    json('PATCH', body),
  );
}

export function listAttendanceDeviceUsers(
  session: Session,
  query: ListAttendanceDeviceUsersQuery = {},
): Promise<AttendanceDeviceUserDto[]> {
  const params = new URLSearchParams();
  if (query.deviceId !== undefined) params.set('deviceId', query.deviceId);
  if (query.employeeId !== undefined) params.set('employeeId', query.employeeId);
  const path = `/v1/attendance/device-users${params.size ? `?${params}` : ''}`;
  return call(session, path, z.array(AttendanceDeviceUserDtoSchema));
}

export function listUnmappedDeviceUsers(session: Session): Promise<UnmappedDeviceUserDto[]> {
  return call(
    session,
    '/v1/attendance/device-users/unmapped',
    z.array(UnmappedDeviceUserDtoSchema),
  );
}

export function createAttendanceDeviceUser(
  session: Session,
  body: CreateAttendanceDeviceUserBody,
): Promise<AttendanceDeviceUserDto> {
  return call(
    session,
    '/v1/attendance/device-users',
    AttendanceDeviceUserDtoSchema,
    json('POST', body),
  );
}

export function updateAttendanceDeviceUser(
  session: Session,
  id: string,
  body: UpdateAttendanceDeviceUserBody,
): Promise<AttendanceDeviceUserDto> {
  return call(
    session,
    `/v1/attendance/device-users/${seg(id)}`,
    AttendanceDeviceUserDtoSchema,
    json('PATCH', body),
  );
}

/** Uploads the file's bytes for checking. Answers the previewed batch (201). */
export function previewAttendanceImport(
  session: Session,
  query: { deviceId: string; format: AttendanceImportFormat; filename: string },
  bytes: ArrayBuffer,
): Promise<AttendanceImportBatchDetailDto> {
  const params = new URLSearchParams({
    deviceId: query.deviceId,
    format: query.format,
    filename: query.filename.slice(0, 200),
  });
  return call(
    session,
    `/v1/attendance/imports/preview?${params}`,
    AttendanceImportBatchDetailDtoSchema,
    {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: bytes,
    },
  );
}

/** Commits a previewed batch; the same key for a double submit makes the API replay the first answer. */
export function commitAttendanceImport(
  session: Session,
  id: string,
  expectedVersion: number,
): Promise<AttendanceImportBatchDto> {
  return call(session, `/v1/attendance/imports/${seg(id)}/commit`, AttendanceImportBatchDtoSchema, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': `attendance-import-commit:${id}:${expectedVersion}`,
    },
    body: JSON.stringify({ expectedVersion }),
  });
}

export function discardAttendanceImport(
  session: Session,
  id: string,
  expectedVersion: number,
): Promise<AttendanceImportBatchDto> {
  return call(
    session,
    `/v1/attendance/imports/${seg(id)}/discard`,
    AttendanceImportBatchDtoSchema,
    json('POST', { expectedVersion }),
  );
}

export function listAttendanceImports(
  session: Session,
  query: {
    status?: AttendanceImportStatus[];
    deviceId?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<AttendanceImportBatchDto[]> {
  const params = new URLSearchParams();
  for (const status of query.status ?? []) params.append('status', status);
  if (query.deviceId !== undefined) params.set('deviceId', query.deviceId);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const path = `/v1/attendance/imports${params.size ? `?${params}` : ''}`;
  return call(session, path, z.array(AttendanceImportBatchDtoSchema));
}

export function getAttendanceImport(
  session: Session,
  id: string,
): Promise<AttendanceImportBatchDetailDto> {
  return call(session, `/v1/attendance/imports/${seg(id)}`, AttendanceImportBatchDetailDtoSchema);
}

export function listAttendanceImportErrors(
  session: Session,
  batchId: string,
): Promise<AttendanceImportErrorDto[]> {
  return call(
    session,
    `/v1/attendance/imports/${seg(batchId)}/errors`,
    z.array(AttendanceImportErrorDtoSchema),
  );
}

export function resolveAttendanceImportError(
  session: Session,
  id: string,
  body: ResolveImportErrorBody,
): Promise<AttendanceImportErrorDto> {
  return call(
    session,
    `/v1/attendance/import-errors/${seg(id)}/resolve`,
    AttendanceImportErrorDtoSchema,
    json('POST', body),
  );
}

export function ignoreAttendanceImportError(
  session: Session,
  id: string,
  body: ResolveImportErrorBody,
): Promise<AttendanceImportErrorDto> {
  return call(
    session,
    `/v1/attendance/import-errors/${seg(id)}/ignore`,
    AttendanceImportErrorDtoSchema,
    json('POST', body),
  );
}
