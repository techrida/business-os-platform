'use server';

import {
  ErrorBodySchema,
  LeaveCancelRequestBodySchema,
  LeaveRequestInputSchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { requireStaffSession } from '@/lib/bff';
import {
  askToCancelLeaveRequest,
  cancelLeaveRequest,
  createLeaveRequest,
  decideLeaveCancel,
  markLeaveEvidenceSeen,
  previewLeaveRequest,
  submitLeaveRequest,
  updateLeaveRequest,
} from '@/lib/api-leave';
import type { LeaveRequestDto, LeaveRequestInput, LeaveRequestPreviewDto } from '@bos/contracts';

export type LeaveActionResult =
  { ok: true; request: LeaveRequestDto; message: string } | { ok: false; message: string };
const codeOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'body' in error
    ? ErrorBodySchema.safeParse(error.body).data?.error?.code
    : undefined;
const messageOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'body' in error
    ? (ErrorBodySchema.safeParse(error.body).data?.error?.message ??
      'Something went wrong. Try again.')
    : 'Something went wrong. Try again.';
const plainMessageOf = (error: unknown) => {
  const code = codeOf(error);
  const plain: Readonly<Record<string, string>> = {
    leave_overlap: 'These dates overlap another leave request for the same person.',
    NO_ELIGIBLE_APPROVER:
      'Nobody can approve this leave request yet. Ask an administrator to check the approvers.',
    leave_cancel_needs_request: 'This leave has started. Ask HR to cancel it.',
    no_employee_record: 'You need an employee record to request leave. Ask HR.',
  };
  return (code && plain[code]) || messageOf(error);
};
const refused = (message: string): LeaveActionResult => ({ ok: false, message });
const refresh = (id?: string) => {
  revalidatePath('/leave');
  if (id) revalidatePath(`/leave/${id}`);
};

export async function previewLeaveAction(
  input: LeaveRequestInput,
): Promise<{ ok: true; preview: LeaveRequestPreviewDto } | { ok: false; message: string }> {
  const session = await requireStaffSession('/leave');
  const parsed = LeaveRequestInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'Choose a leave type and dates.' };
  try {
    return { ok: true, preview: await previewLeaveRequest(session, parsed.data) };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}
export async function saveLeaveDraftAction(input: {
  id: string | null;
  expectedVersion: number | null;
  request: LeaveRequestInput;
}): Promise<LeaveActionResult> {
  const session = await requireStaffSession('/leave');
  const parsed = LeaveRequestInputSchema.safeParse(input.request);
  if (!parsed.success) return refused('Choose a leave type and dates.');
  try {
    const request =
      input.id === null
        ? await createLeaveRequest(session, parsed.data)
        : await updateLeaveRequest(session, input.id, {
            expectedVersion: input.expectedVersion ?? 0,
            request: parsed.data,
          });
    refresh(request.id);
    return { ok: true, request, message: 'Draft saved.' };
  } catch (error) {
    return refused(plainMessageOf(error));
  }
}
export async function submitLeaveAction(input: {
  id: string;
  expectedVersion: number;
  key: string;
}): Promise<LeaveActionResult> {
  const session = await requireStaffSession('/leave');
  try {
    const request = await submitLeaveRequest(
      session,
      input.id,
      { expectedVersion: input.expectedVersion },
      input.key,
    );
    refresh(input.id);
    return { ok: true, request, message: 'Leave request sent.' };
  } catch (error) {
    return refused(plainMessageOf(error));
  }
}
export async function cancelLeaveAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<LeaveActionResult> {
  const session = await requireStaffSession('/leave');
  try {
    const request = await cancelLeaveRequest(session, input.id, {
      expectedVersion: input.expectedVersion,
    });
    refresh(input.id);
    return { ok: true, request, message: 'Leave request cancelled.' };
  } catch (error) {
    return refused(plainMessageOf(error));
  }
}
export async function askToCancelLeaveAction(input: {
  id: string;
  expectedVersion: number;
  reason: string;
}): Promise<LeaveActionResult> {
  const session = await requireStaffSession('/leave');
  const parsed = LeaveCancelRequestBodySchema.safeParse({
    expectedVersion: input.expectedVersion,
    reason: input.reason,
  });
  if (!parsed.success) return refused('Write the reason.');
  try {
    const request = await askToCancelLeaveRequest(session, input.id, parsed.data);
    refresh(input.id);
    return { ok: true, request, message: 'Cancellation asked. HR will decide.' };
  } catch (error) {
    return refused(plainMessageOf(error));
  }
}
export async function decideLeaveCancelAction(input: {
  id: string;
  expectedVersion: number;
  decision: 'accept' | 'refuse';
}): Promise<LeaveActionResult> {
  const session = await requireStaffSession('/leave');
  try {
    const request = await decideLeaveCancel(session, input.id, input);
    refresh(input.id);
    return {
      ok: true,
      request,
      message:
        input.decision === 'accept'
          ? 'Leave cancelled. The days are back in the balance.'
          : 'Cancellation refused.',
    };
  } catch (error) {
    return refused(messageOf(error));
  }
}
export async function paperSeenAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<LeaveActionResult> {
  const session = await requireStaffSession('/leave');
  try {
    const request = await markLeaveEvidenceSeen(session, input.id, {
      expectedVersion: input.expectedVersion,
    });
    refresh(input.id);
    return { ok: true, request, message: 'Paper marked as seen.' };
  } catch (error) {
    return refused(messageOf(error));
  }
}
