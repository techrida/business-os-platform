import type {
  CheckinDirection,
  CheckinLocationStatus,
  CheckinPhotoStatus,
  CheckinWorkMode,
} from '@bos/contracts';

export const CHECKIN_DIRECTION_LABELS: Readonly<Record<CheckinDirection, string>> = {
  in: 'Check in',
  out: 'Check out',
};

export const CHECKIN_LOCATION_STATUS_LABELS: Readonly<Record<CheckinLocationStatus, string>> = {
  captured: 'Location captured',
  denied: 'Location denied',
  unavailable: 'Location unavailable',
  not_collected: 'Not collected',
  purged: 'Removed after the retention period',
};

export const CHECKIN_PHOTO_STATUS_LABELS: Readonly<Record<CheckinPhotoStatus, string>> = {
  pending: 'Checking photo',
  clean: 'Photo received',
  missing: 'Photo missing',
  infected: 'Photo refused',
  not_collected: 'Not collected',
  purged: 'Removed after the retention period',
};

export const CHECKIN_WORK_MODE_LABELS: Readonly<Record<CheckinWorkMode, string>> = {
  office: 'Office',
  remote: 'Remote',
  field: 'Field',
};

export const NOT_RECORDED = 'Not recorded. Try again, or request a correction.';
export const LOCATION_REQUIRED =
  'Location is required to check in. Allow it in the browser and try again.';
export const PHOTO_NOT_COLLECTED = 'Photo is not collected.';
export const LOCATION_NOT_COLLECTED = 'Location is not collected.';

/** HH:mm in Kathmandu time. */
export function formatCheckinTime(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kathmandu',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}
