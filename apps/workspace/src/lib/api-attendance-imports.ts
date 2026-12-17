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

import { call, jsonInit, queryPath, seg } from './api-call';
import type { Session } from './session';

// The workspace's client of the attendance device, device-user and file-import routes (P7 unit H17). Server-only:
// every call carries the user's access token. A preview upload sends the file's raw bytes; the API parses and checks
// them, and each response is parsed with the contract's schema.

export function listAttendanceDevices(session: Session): Promise<AttendanceDeviceDto[]> {
  return call(session, '/v1/attendance/devices', z.array(AttendanceDeviceDtoSchema));
}

export function createAttendanceDevice(
  session: Session,
  body: CreateAttendanceDeviceBody,
): Promise<AttendanceDeviceDto> {
  return call(session, '/v1/attendance/devices', AttendanceDeviceDtoSchema, jsonInit('POST', body));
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
    jsonInit('PATCH', body),
  );
}

export function listAttendanceDeviceUsers(
  session: Session,
  query: ListAttendanceDeviceUsersQuery = {},
): Promise<AttendanceDeviceUserDto[]> {
  return call(
    session,
    queryPath('/v1/attendance/device-users', query),
    z.array(AttendanceDeviceUserDtoSchema),
  );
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
    jsonInit('POST', body),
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
    jsonInit('PATCH', body),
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
  return call(
    session,
    `/v1/attendance/imports/${seg(id)}/commit`,
    AttendanceImportBatchDtoSchema,
    jsonInit('POST', { expectedVersion }, `attendance-import-commit:${id}:${expectedVersion}`),
  );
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
    jsonInit('POST', { expectedVersion }),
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
  return call(
    session,
    queryPath('/v1/attendance/imports', query),
    z.array(AttendanceImportBatchDtoSchema),
  );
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
    jsonInit('POST', body),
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
    jsonInit('POST', body),
  );
}
