import { createHash } from 'node:crypto';

import { DOCUMENT_STATUSES } from '@bos/db';
import type {
  CheckinDirection,
  CheckinLocationInput,
  CheckinLocationStatus,
} from '@bos/contracts';

export type CheckinDirectionCheck = 'ok' | 'already_checked_in' | 'not_checked_in';

export interface ResolvedLocation {
  status: CheckinLocationStatus;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
}

export function consentTextSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function checkDirection(
  last: CheckinDirection | null,
  direction: CheckinDirection,
): CheckinDirectionCheck {
  if (direction === 'in') return last === 'in' ? 'already_checked_in' : 'ok';
  return last === 'in' ? 'ok' : 'not_checked_in';
}

export function todayState(
  last: CheckinDirection | null,
): 'not_checked_in' | 'checked_in' | 'checked_out' {
  if (last === null) return 'not_checked_in';
  return last === 'in' ? 'checked_in' : 'checked_out';
}

export function resolveLocation(
  input: CheckinLocationInput,
  collects: boolean,
  required: boolean,
): ResolvedLocation | 'location_required' {
  if (!collects) {
    return { status: 'not_collected', latitude: null, longitude: null, accuracyM: null };
  }
  if (input.status === 'captured') {
    return {
      status: 'captured',
      latitude: input.latitude,
      longitude: input.longitude,
      accuracyM: input.accuracyM,
    };
  }
  if (required) return 'location_required';
  return {
    status: input.status === 'not_collected' ? 'unavailable' : input.status,
    latitude: null,
    longitude: null,
    accuracyM: null,
  };
}

export function photoStatusFromVersion(
  version: { status: (typeof DOCUMENT_STATUSES)[number] } | null,
  documentRemoved: boolean,
  overdue: boolean,
): 'pending' | 'clean' | 'infected' | 'missing' {
  if (documentRemoved) return 'missing';
  if (version === null) return overdue ? 'missing' : 'pending';
  switch (version.status) {
    case 'clean':
      return 'clean';
    case 'infected':
    case 'rejected':
      return 'infected';
    case 'scan_failed':
      return 'missing';
    case 'awaiting_content':
      return overdue ? 'missing' : 'pending';
    case 'quarantined':
      return 'pending';
  }
}

export function kathmanduClock(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kathmandu',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}
