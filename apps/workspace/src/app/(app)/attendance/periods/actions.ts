'use server';

import {
  ErrorBodySchema,
  PeriodReopenRequestBodySchema,
  type AttendancePeriodDto,
  type PeriodReopenScopeValue,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { lockAttendancePeriod, requestPeriodReopen } from '@/lib/api-attendance-periods';
import { requireStaffSession } from '@/lib/bff';

export type PeriodActionResult =
  { ok: true; period: AttendancePeriodDto; message: string } | { ok: false; message: string };

const PATH = '/attendance/periods';
const FALLBACK = 'Something went wrong. Try again.';

function bodyOf(error: unknown) {
  if (typeof error === 'object' && error !== null && 'body' in error) {
    return ErrorBodySchema.safeParse(error.body).data?.error;
  }
  return undefined;
}
const codeOf = (error: unknown): string | undefined => bodyOf(error)?.code;
const messageOf = (error: unknown): string => bodyOf(error)?.message ?? FALLBACK;
const refused = (message: string): PeriodActionResult => ({ ok: false, message });

export async function lockPeriodAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<PeriodActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const period = await lockAttendancePeriod(session, input.id, {
      expectedVersion: input.expectedVersion,
    });
    revalidatePath(PATH);
    return { ok: true, period, message: 'Period locked.' };
  } catch (error) {
    switch (codeOf(error)) {
      case 'period_not_ended':
        return refused('This period has not ended yet.');
      case 'period_days_queued':
        return refused('Some days are still being recalculated. Try again in 15 minutes.');
      case 'period_locked':
        return refused('This period is already locked.');
      default:
        return refused(messageOf(error));
    }
  }
}

export async function requestReopenAction(input: {
  id: string;
  expectedVersion: number;
  scope: PeriodReopenScopeValue;
  reason: string;
  key: string;
}): Promise<PeriodActionResult> {
  const session = await requireStaffSession(PATH);
  const parsed = PeriodReopenRequestBodySchema.safeParse({
    expectedVersion: input.expectedVersion,
    scope: input.scope,
    reason: input.reason,
  });
  if (!parsed.success) return refused('Write the reason.');
  try {
    const period = await requestPeriodReopen(session, input.id, parsed.data, input.key);
    revalidatePath(PATH);
    return { ok: true, period, message: 'Reopening asked. Finance and Management will decide.' };
  } catch (error) {
    switch (codeOf(error)) {
      case 'period_not_locked':
        return refused('This period is open. There is nothing to reopen.');
      case 'reopen_already_requested':
        return refused('A request to reopen this period is already waiting.');
      case 'NO_ELIGIBLE_APPROVER':
        return refused('Nobody can approve reopening yet. Ask an administrator.');
      default:
        return refused(messageOf(error));
    }
  }
}
