'use server';

import { ErrorBodySchema, RecalculateAttendanceBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { recalculateAttendance } from '@/lib/api-attendance';
import { requireStaffSession } from '@/lib/bff';

export type RecalculateActionResult =
  | { ok: true; queued: number; message: string }
  | { ok: false; message: string };

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('body' in error)) return undefined;
  return ErrorBodySchema.safeParse(error.body).data?.error.code;
}

function messageOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'body' in error) {
    const parsed = ErrorBodySchema.safeParse(error.body);
    const message = parsed.data?.error.message;
    if (message) return message;
  }
  return 'Something went wrong. Try again.';
}

export async function recalculateAction(input: {
  from: string;
  to: string;
}): Promise<RecalculateActionResult> {
  const session = await requireStaffSession('/attendance/admin');
  const parsed = RecalculateAttendanceBodySchema.safeParse({ from: input.from, to: input.to });
  if (!parsed.success) return { ok: false, message: 'Choose a start and an end date.' };

  try {
    const result = await recalculateAttendance(session, parsed.data);
    revalidatePath('/attendance/admin');
    return {
      ok: true,
      queued: result.queued,
      message: `Recalculation queued for ${result.queued} ${result.queued === 1 ? 'day' : 'days'}.`,
    };
  } catch (error) {
    if (codeOf(error) === 'period_locked') {
      return {
        ok: false,
        message: 'Part of this range is in a locked period. Ask to reopen the period first.',
      };
    }
    return { ok: false, message: messageOf(error) };
  }
}
