'use server';

import {
  AttendanceCorrectionInputSchema,
  ErrorBodySchema,
  type AttendanceCorrectionDto,
  type AttendanceCorrectionInput,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import {
  cancelAttendanceCorrection,
  createAttendanceCorrection,
  submitAttendanceCorrection,
  updateAttendanceCorrection,
} from '@/lib/api-attendance-periods';
import { requireStaffSession } from '@/lib/bff';

export type CorrectionActionResult =
  | { ok: true; correction: AttendanceCorrectionDto; message: string }
  | { ok: false; message: string };

const PATH = '/attendance/corrections';
const FALLBACK = 'Something went wrong. Try again.';

function bodyOf(error: unknown) {
  if (typeof error === 'object' && error !== null && 'body' in error) {
    return ErrorBodySchema.safeParse(error.body).data?.error;
  }
  return undefined;
}
const codeOf = (error: unknown): string | undefined => bodyOf(error)?.code;
const messageOf = (error: unknown): string => bodyOf(error)?.message ?? FALLBACK;
const refused = (message: string): CorrectionActionResult => ({ ok: false, message });
const refresh = (id: string) => {
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${id}`);
};

export async function saveCorrectionDraftAction(input: {
  id: string | null;
  expectedVersion: number | null;
  correction: AttendanceCorrectionInput;
}): Promise<CorrectionActionResult> {
  const session = await requireStaffSession(PATH);
  const parsed = AttendanceCorrectionInputSchema.safeParse(input.correction);
  if (!parsed.success) return refused('Fill in the day, the kind, a time and the reason.');
  try {
    const correction =
      input.id === null
        ? await createAttendanceCorrection(session, parsed.data)
        : await updateAttendanceCorrection(session, input.id, {
            expectedVersion: input.expectedVersion ?? 0,
            correction: parsed.data,
          });
    refresh(correction.id);
    return { ok: true, correction, message: 'Draft saved.' };
  } catch (error) {
    switch (codeOf(error)) {
      case 'no_employee_record':
        return refused('You need an employee record to request a correction. Ask HR.');
      case 'correction_not_editable':
        return refused('This correction can no longer be changed.');
      case 'bad_request':
        return refused(messageOf(error));
      default:
        return refused(messageOf(error));
    }
  }
}

export async function submitCorrectionAction(input: {
  id: string;
  expectedVersion: number;
  key: string;
}): Promise<CorrectionActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const correction = await submitAttendanceCorrection(
      session,
      input.id,
      { expectedVersion: input.expectedVersion },
      input.key,
    );
    refresh(input.id);
    return { ok: true, correction, message: 'Correction sent.' };
  } catch (error) {
    switch (codeOf(error)) {
      case 'NO_ELIGIBLE_APPROVER':
        return refused('Nobody can approve this correction yet. Ask an administrator.');
      case 'correction_not_editable':
        return refused('This correction can no longer be changed.');
      case 'bad_request':
        return refused(messageOf(error));
      default:
        return refused(messageOf(error));
    }
  }
}

export async function cancelCorrectionAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<CorrectionActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const correction = await cancelAttendanceCorrection(session, input.id, {
      expectedVersion: input.expectedVersion,
    });
    refresh(input.id);
    return { ok: true, correction, message: 'Correction cancelled.' };
  } catch (error) {
    if (codeOf(error) === 'correction_status_invalid')
      return refused('This correction cannot be cancelled now.');
    return refused(messageOf(error));
  }
}
