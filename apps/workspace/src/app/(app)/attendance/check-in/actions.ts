'use server';

import type { AttendanceCheckinDto, CreateCheckinBody } from '@bos/contracts';
import { AcceptConsentBodySchema, CreateCheckinBodySchema, ErrorBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { isUuid } from '@/app/api/pm/_shared';
import {
  acceptAttendanceConsent,
  createCheckin,
  withdrawAttendanceConsent,
} from '@/lib/api-attendance-checkins';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { fail, ok, type ActionState } from '../../settings/action-state';
import { NOT_RECORDED } from '@/components/people/labels/attendance-checkins';

export type CheckInResult =
  | { status: 'ok'; checkin: AttendanceCheckinDto }
  | { status: 'error'; message: string; retry: boolean };

export async function checkInAction(
  body: CreateCheckinBody,
  idempotencyKey: string,
): Promise<CheckInResult> {
  const session = await requireStaffSession('/attendance/check-in');
  const parsed = CreateCheckinBodySchema.safeParse(body);
  if (!parsed.success || !isUuid(idempotencyKey)) {
    return { status: 'error', message: 'Check the form and try again.', retry: false };
  }
  try {
    const checkin = await createCheckin(session, parsed.data, idempotencyKey);
    revalidatePath('/attendance/check-in');
    revalidatePath('/');
    return { status: 'ok', checkin };
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 404, 409].includes(error.status)) {
      const parsedError = ErrorBodySchema.safeParse(error.body);
      return {
        status: 'error',
        message: parsedError.success
          ? parsedError.data.error.message
          : 'Check-in could not be recorded.',
        retry: false,
      };
    }
    return { status: 'error', message: NOT_RECORDED, retry: true };
  }
}

export async function acceptConsentAction(
  consentVersion: number,
  textSha256: string,
): Promise<ActionState> {
  const parsed = AcceptConsentBodySchema.safeParse({ consentVersion, textSha256 });
  if (!parsed.success) return fail('Check the form and try again.');
  const session = await requireStaffSession('/attendance/check-in');
  try {
    await acceptAttendanceConsent(session, parsed.data);
    revalidatePath('/attendance/check-in');
    return ok('Thank you.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const parsedError = ErrorBodySchema.safeParse(error.body);
      return fail(
        parsedError.success
          ? parsedError.data.error.message
          : 'The check-in terms changed. Read them again.',
      );
    }
    return fail('Not saved. Try again.');
  }
}

export async function withdrawConsentAction(): Promise<ActionState> {
  const session = await requireStaffSession('/attendance/check-in');
  try {
    await withdrawAttendanceConsent(session);
    revalidatePath('/attendance/check-in');
    return ok('Consent withdrawn.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const parsedError = ErrorBodySchema.safeParse(error.body);
      return fail(
        parsedError.success ? parsedError.data.error.message : 'Consent could not be withdrawn.',
      );
    }
    return fail('Not saved. Try again.');
  }
}
