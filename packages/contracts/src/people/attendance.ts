// Attendance devices, device-user mapping, file imports and the import error queue (P7 unit H17; plan
// names/people/api.md section 11c).
import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';
import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  PeopleReasonSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

export const ATTENDANCE_DEVICE_TRANSPORTS = ['file_import', 'push'] as const;
export const AttendanceDeviceTransportSchema = z.enum(ATTENDANCE_DEVICE_TRANSPORTS);
export type AttendanceDeviceTransport = z.infer<typeof AttendanceDeviceTransportSchema>;
export const ATTENDANCE_DEVICE_STATUSES = ['active', 'retired'] as const;
export const AttendanceDeviceStatusSchema = z.enum(ATTENDANCE_DEVICE_STATUSES);
export type AttendanceDeviceStatus = z.infer<typeof AttendanceDeviceStatusSchema>;
export const ATTENDANCE_IMPORT_SOURCES = ['file', 'push'] as const;
export const AttendanceImportSourceSchema = z.enum(ATTENDANCE_IMPORT_SOURCES);
export type AttendanceImportSource = z.infer<typeof AttendanceImportSourceSchema>;
export const ATTENDANCE_IMPORT_STATUSES = [
  'previewed',
  'committed',
  'expired',
  'discarded',
] as const;
export const AttendanceImportStatusSchema = z.enum(ATTENDANCE_IMPORT_STATUSES);
export type AttendanceImportStatus = z.infer<typeof AttendanceImportStatusSchema>;
export const ATTENDANCE_IMPORT_ERROR_CODES = [
  'bad_timestamp',
  'future_time',
  'unknown_device',
  'bad_format',
] as const;
export const AttendanceImportErrorCodeSchema = z.enum(ATTENDANCE_IMPORT_ERROR_CODES);
export type AttendanceImportErrorCode = z.infer<typeof AttendanceImportErrorCodeSchema>;
export const ATTENDANCE_IMPORT_ERROR_STATUSES = ['open', 'resolved', 'ignored'] as const;
export const AttendanceImportErrorStatusSchema = z.enum(ATTENDANCE_IMPORT_ERROR_STATUSES);
export type AttendanceImportErrorStatus = z.infer<typeof AttendanceImportErrorStatusSchema>;

/** (H17) The parser keys of attendance_import_batches.format. Not a database CHECK: H28 may add 'push'. */
export const ATTENDANCE_IMPORT_FORMATS = ['zk_attlog', 'csv_basic'] as const;
export const AttendanceImportFormatSchema = z.enum(ATTENDANCE_IMPORT_FORMATS);
export type AttendanceImportFormat = z.infer<typeof AttendanceImportFormatSchema>;
/** (H17) Largest upload, as the party import (PARTY_IMPORT_MAX_BYTES). */
export const ATTENDANCE_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
/** (H17) Most non-empty lines one file may have. */
export const ATTENDANCE_IMPORT_MAX_LINES = 20_000;
/** (H17) Preview rows and preview errors a detail answer carries. */
export const ATTENDANCE_IMPORT_PREVIEW_LIMIT = 200;

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const CreateAttendanceDeviceBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  serialNo: z.string().trim().min(1).max(80),
  model: optionalText(80),
  location: optionalText(160),
  transport: AttendanceDeviceTransportSchema,
});
export type CreateAttendanceDeviceBody = z.infer<typeof CreateAttendanceDeviceBodySchema>;

export const UpdateAttendanceDeviceBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  device: z.strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    serialNo: z.string().trim().min(1).max(80).optional(),
    model: optionalText(80),
    location: optionalText(160),
    status: AttendanceDeviceStatusSchema.optional(),
  }),
});
export type UpdateAttendanceDeviceBody = z.infer<typeof UpdateAttendanceDeviceBodySchema>;

export const AttendanceDeviceDtoSchema = z.strictObject({
  id: peopleId,
  name: z.string(),
  serialNo: z.string(),
  model: z.string().nullable(),
  location: z.string().nullable(),
  transport: AttendanceDeviceTransportSchema,
  status: AttendanceDeviceStatusSchema,
  lastImportAt: peopleDateTime.nullable(),
  lastSeenAt: peopleDateTime.nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
});
export type AttendanceDeviceDto = z.infer<typeof AttendanceDeviceDtoSchema>;

/** (H17) Query of GET /v1/attendance/device-users. */
export const ListAttendanceDeviceUsersQuerySchema = z.strictObject({
  deviceId: peopleId.optional(),
  employeeId: peopleId.optional(),
});
export type ListAttendanceDeviceUsersQuery = z.infer<typeof ListAttendanceDeviceUsersQuerySchema>;

export const CreateAttendanceDeviceUserBodySchema = z.strictObject({
  deviceId: peopleId.nullable().optional(),
  deviceUserId: z.string().trim().min(1).max(40),
  employeeId: peopleId,
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable().optional(),
});
export type CreateAttendanceDeviceUserBody = z.infer<typeof CreateAttendanceDeviceUserBodySchema>;

export const UpdateAttendanceDeviceUserBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  mapping: z.strictObject({
    employeeId: peopleId.optional(),
    effectiveFrom: peopleDate.optional(),
    effectiveTo: peopleDate.nullable().optional(),
  }),
});
export type UpdateAttendanceDeviceUserBody = z.infer<typeof UpdateAttendanceDeviceUserBodySchema>;

export const AttendanceDeviceUserDtoSchema = z.strictObject({
  id: peopleId,
  deviceId: peopleId.nullable(),
  deviceUserId: z.string(),
  employeeId: peopleId,
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  employee: EmployeeRefDtoSchema,
  deviceName: z.string().nullable(),
});
export type AttendanceDeviceUserDto = z.infer<typeof AttendanceDeviceUserDtoSchema>;

export const UnmappedDeviceUserDtoSchema = z.strictObject({
  deviceId: peopleId,
  deviceName: z.string(),
  deviceUserId: z.string(),
  punches: z.number().int(),
  firstPunchAt: peopleDateTime,
  lastPunchAt: peopleDateTime,
});
export type UnmappedDeviceUserDto = z.infer<typeof UnmappedDeviceUserDtoSchema>;

export const AttendanceImportPreviewRowSchema = z.strictObject({
  lineNo: z.number().int(),
  deviceUserId: z.string(),
  punchedAt: peopleDateTime,
  punchType: z.string().nullable(),
  verifyMode: z.string().nullable(),
  payloadHash: z.string(),
  state: z.enum(['new', 'duplicate']),
});
export type AttendanceImportPreviewRow = z.infer<typeof AttendanceImportPreviewRowSchema>;

/** (H17) One unreadable line kept on the preview until commit, when it becomes an attendance_import_errors row. */
export const AttendanceImportPreviewErrorSchema = z.strictObject({
  lineNo: z.number().int(),
  rawLine: z.string(),
  errorCode: AttendanceImportErrorCodeSchema,
});
export type AttendanceImportPreviewError = z.infer<typeof AttendanceImportPreviewErrorSchema>;

/** (H17) Query of POST /v1/attendance/imports/preview; the body is the file's raw bytes. */
export const PreviewAttendanceImportQuerySchema = z.strictObject({
  deviceId: peopleId,
  format: AttendanceImportFormatSchema,
  filename: z
    .string()
    .trim()
    .min(1)
    .max(200)
    // eslint-disable-next-line no-control-regex -- refusing control characters is the point
    .refine((v) => !/[\u0000-\u001F\u007F]/.test(v), 'must not contain control characters')
    .default('attendance.dat'),
});
export type PreviewAttendanceImportQuery = z.infer<typeof PreviewAttendanceImportQuerySchema>;

export const ListAttendanceImportsQuerySchema = z.strictObject({
  status: multi(AttendanceImportStatusSchema).optional(),
  deviceId: peopleId.optional(),
  ...limitOffset(),
});
export type ListAttendanceImportsQuery = z.infer<typeof ListAttendanceImportsQuerySchema>;

export const AttendanceImportBatchDtoSchema = z.strictObject({
  id: peopleId,
  deviceId: peopleId,
  source: AttendanceImportSourceSchema,
  fileName: z.string().nullable(),
  fileSha256: z.string().nullable(),
  format: z.string(),
  status: AttendanceImportStatusSchema,
  rowsTotal: z.number().int(),
  rowsNew: z.number().int(),
  rowsDuplicate: z.number().int(),
  rowsInvalid: z.number().int(),
  rowsDigest: z.string().nullable(),
  punchMin: peopleDateTime.nullable(),
  punchMax: peopleDateTime.nullable(),
  importedBy: peopleId,
  committedAt: peopleDateTime.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  deviceName: z.string(),
  importedByName: z.string(),
});
export type AttendanceImportBatchDto = z.infer<typeof AttendanceImportBatchDtoSchema>;

export const AttendanceImportBatchDetailDtoSchema = AttendanceImportBatchDtoSchema.extend({
  previewRows: z.array(AttendanceImportPreviewRowSchema),
  /** (H17) */
  previewErrors: z.array(AttendanceImportPreviewErrorSchema),
  openErrors: z.number().int(),
});
export type AttendanceImportBatchDetailDto = z.infer<typeof AttendanceImportBatchDetailDtoSchema>;

export const AttendanceImportErrorDtoSchema = z.strictObject({
  id: peopleId,
  batchId: peopleId,
  lineNo: z.number().int(),
  rawLine: z.string(),
  errorCode: AttendanceImportErrorCodeSchema,
  status: AttendanceImportErrorStatusSchema,
  resolvedBy: peopleId.nullable(),
  resolvedAt: peopleDateTime.nullable(),
  resolutionNote: z.string().nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
});
export type AttendanceImportErrorDto = z.infer<typeof AttendanceImportErrorDtoSchema>;

export const ResolveImportErrorBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  note: PeopleReasonSchema,
});
export type ResolveImportErrorBody = z.infer<typeof ResolveImportErrorBodySchema>;
