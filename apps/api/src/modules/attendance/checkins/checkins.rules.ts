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
  void createHash;
  void text;
  throw new Error('not implemented');
}

export function checkDirection(
  last: CheckinDirection | null,
  direction: CheckinDirection,
): CheckinDirectionCheck {
  void last;
  void direction;
  throw new Error('not implemented');
}

export function todayState(
  last: CheckinDirection | null,
): 'not_checked_in' | 'checked_in' | 'checked_out' {
  void last;
  throw new Error('not implemented');
}

export function resolveLocation(
  input: CheckinLocationInput,
  collects: boolean,
  required: boolean,
): ResolvedLocation | 'location_required' {
  void input;
  void collects;
  void required;
  throw new Error('not implemented');
}

export function photoStatusFromVersion(
  version: { status: (typeof DOCUMENT_STATUSES)[number] } | null,
  documentRemoved: boolean,
  overdue: boolean,
): 'pending' | 'clean' | 'infected' | 'missing' {
  void version;
  void documentRemoved;
  void overdue;
  throw new Error('not implemented');
}

export function kathmanduClock(at: Date): string {
  void at;
  throw new Error('not implemented');
}
