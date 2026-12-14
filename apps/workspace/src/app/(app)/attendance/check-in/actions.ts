'use server';

import type {
  AttendanceCheckinDto,
  CreateCheckinBody,
} from '@bos/contracts';

import type { ActionState } from '../../settings/action-state';

export type CheckInResult =
  | { status: 'ok'; checkin: AttendanceCheckinDto }
  | { status: 'error'; message: string; retry: boolean };

export async function checkInAction(
  _body: CreateCheckinBody,
  _idempotencyKey: string,
): Promise<CheckInResult> {
  throw new Error('not implemented');
}

export async function acceptConsentAction(
  _consentVersion: number,
  _textSha256: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function withdrawConsentAction(): Promise<ActionState> {
  throw new Error('not implemented');
}
