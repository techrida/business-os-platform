'use server';

import {
  CreateExpenseClaimBodySchema,
  ErrorBodySchema,
  PutExpenseClaimLinesBodySchema,
  UpdateExpenseClaimBodySchema,
  type ExpenseClaimDto,
  type ExpenseClaimLineInput,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import {
  cancelExpenseClaim,
  createExpenseClaim,
  putExpenseClaimLines,
  submitExpenseClaim,
  linkClaimAdvance,
  updateExpenseClaim,
} from '@/lib/api-expenses';
import { requireStaffSession } from '@/lib/bff';

import { keyOf } from '../settings/company-accounts/idempotency';

// Server Actions of the claim screens (P7 H14). Each action is its own request, so each reads the session again.

/**
 * `version` on a refusal: the header was saved and moved the claim's version before the lines were refused, so the
 * form keeps that version and its next save is not refused as stale.
 */
export type ClaimActionResult =
  { ok: true; claim: ExpenseClaimDto } | { ok: false; message: string; version?: number };

const PATH = '/expenses';
const FALLBACK = 'Something went wrong. Try again.';
const NEED_HEADER = 'Enter the purpose and the cost centre first.';

function bodyOf(error: unknown) {
  if (typeof error === 'object' && error !== null && 'body' in error) {
    return ErrorBodySchema.safeParse(error.body).data?.error;
  }
  return undefined;
}
const codeOf = (error: unknown): string | undefined => bodyOf(error)?.code;
const messageOf = (error: unknown): string => bodyOf(error)?.message ?? FALLBACK;

function refused(message: string): ClaimActionResult {
  return { ok: false, message };
}

export async function createClaimDraftAction(input: {
  purpose: string;
  costCenterId: string;
  projectId: string | null;
}): Promise<ClaimActionResult> {
  const session = await requireStaffSession(PATH);
  const parsed = CreateExpenseClaimBodySchema.safeParse({
    purpose: input.purpose,
    costCenterId: input.costCenterId,
    ...(input.projectId === null ? {} : { projectId: input.projectId }),
  });
  if (!parsed.success) return refused(NEED_HEADER);
  try {
    // No revalidate here: the draft is made while the person is still filling the form.
    const claim = await createExpenseClaim(session, parsed.data);
    return { ok: true, claim };
  } catch (error) {
    if (codeOf(error) === 'no_employee_record')
      return refused('You need an employee record to file expenses. Ask HR.');
    return refused(messageOf(error));
  }
}

function saveRefusal(error: unknown): string {
  switch (codeOf(error)) {
    case 'fx_rate_stale':
      return 'The exchange rate for a line is out of date. Ask Finance to add a current rate.';
    case 'expense_claim_not_editable':
      return 'This claim can no longer be changed.';
    default:
      return messageOf(error);
  }
}

export async function saveClaimAction(input: {
  id: string;
  expectedVersion: number;
  header: { purpose: string; costCenterId: string; projectId: string | null };
  lines: ExpenseClaimLineInput[];
}): Promise<ClaimActionResult> {
  const session = await requireStaffSession(PATH);
  // Both bodies are checked before the first write, so a bad line never leaves a saved header behind.
  const lines = PutExpenseClaimLinesBodySchema.safeParse({
    expectedVersion: input.expectedVersion,
    lines: input.lines,
  });
  if (!lines.success)
    return refused('Check each line: category, date, amount and currency are needed.');
  const header = UpdateExpenseClaimBodySchema.safeParse({
    expectedVersion: input.expectedVersion,
    claim: input.header,
  });
  if (!header.success) return refused(NEED_HEADER);

  let version: number;
  try {
    version = (await updateExpenseClaim(session, input.id, header.data)).version;
  } catch (error) {
    return refused(saveRefusal(error));
  }
  try {
    const claim = await putExpenseClaimLines(session, input.id, {
      expectedVersion: version,
      lines: lines.data.lines,
    });
    revalidatePath(PATH);
    return { ok: true, claim };
  } catch (error) {
    return { ok: false, message: saveRefusal(error), version };
  }
}

export async function submitClaimAction(input: {
  id: string;
  expectedVersion: number;
  key: string;
}): Promise<ClaimActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const claim = await submitExpenseClaim(
      session,
      input.id,
      { expectedVersion: input.expectedVersion },
      keyOf(input.key),
    );
    revalidatePath(PATH);
    return { ok: true, claim };
  } catch (error) {
    // expense_claim_empty, expense_receipt_required, expense_over_limit and fx_rate_stale are written for the person.
    return refused(messageOf(error));
  }
}

export async function cancelClaimAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<ClaimActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const claim = await cancelExpenseClaim(session, input.id, {
      expectedVersion: input.expectedVersion,
    });
    revalidatePath(PATH);
    return { ok: true, claim };
  } catch (error) {
    if (codeOf(error) === 'expense_claim_status_invalid')
      return refused('This claim cannot be cancelled now.');
    return refused(messageOf(error));
  }
}

/** Links or unlinks a disbursed travel advance while the claim remains editable. */
export async function linkAdvanceAction(input: {
  claimId: string;
  expectedVersion: number;
  advanceId: string | null;
}): Promise<ClaimActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const claim = await linkClaimAdvance(session, input.claimId, {
      expectedVersion: input.expectedVersion,
      advanceId: input.advanceId,
    });
    revalidatePath(`${PATH}/claims/${input.claimId}`);
    return { ok: true, claim };
  } catch (error) {
    return refused(messageOf(error));
  }
}
