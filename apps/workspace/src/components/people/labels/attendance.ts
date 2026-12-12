// Screen words of attendance devices and file imports (P7 unit H17; names/people/ui.md section 2). Pure: no I/O.
import type {
  AttendanceDeviceStatus,
  AttendanceDeviceTransport,
  AttendanceImportErrorCode,
  AttendanceImportErrorStatus,
  AttendanceImportFormat,
  AttendanceImportStatus,
} from '@bos/contracts';

export const ATTENDANCE_DEVICE_STATUS_LABELS: Readonly<Record<AttendanceDeviceStatus, string>> = {
  active: 'Active',
  retired: 'Retired',
};
export const ATTENDANCE_DEVICE_TRANSPORT_LABELS: Readonly<
  Record<AttendanceDeviceTransport, string>
> = { file_import: 'File import', push: 'Push' };
export const ATTENDANCE_IMPORT_STATUS_LABELS: Readonly<Record<AttendanceImportStatus, string>> = {
  previewed: 'Previewed',
  committed: 'Committed',
  expired: 'Expired',
  discarded: 'Discarded',
};
export const ATTENDANCE_IMPORT_STATUS_TONES: Readonly<
  Record<AttendanceImportStatus, 'pending' | 'success' | 'disabled' | 'neutral'>
> = { previewed: 'pending', committed: 'success', expired: 'disabled', discarded: 'neutral' };
export const ATTENDANCE_IMPORT_ERROR_CODE_LABELS: Readonly<
  Record<AttendanceImportErrorCode, string>
> = {
  bad_timestamp: 'Bad timestamp',
  future_time: 'Future time',
  unknown_device: 'Unknown device',
  bad_format: 'Bad format',
};
export const ATTENDANCE_IMPORT_ERROR_STATUS_LABELS: Readonly<
  Record<AttendanceImportErrorStatus, string>
> = { open: 'Open', resolved: 'Resolved', ignored: 'Ignored' };
export const ATTENDANCE_IMPORT_FORMAT_LABELS: Readonly<Record<AttendanceImportFormat, string>> = {
  zk_attlog: 'ZKTeco attendance log (.dat)',
  csv_basic: 'CSV (device_user_id, punched_at)',
};
export const DEVICE_SERIAL_TAKEN = 'A device with this serial number is already registered.';
export const MAPPING_OVERLAP = 'This device user id is already mapped for some of these dates.';
