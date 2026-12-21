'use server';

import {
  TravelAdvanceInputSchema,
  type TravelAdvanceDto,
  type TravelAdvanceInput,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import {
  cancelTravelAdvance,
  createExpenseClaim,
  createTravelAdvance,
  getTravelAdvance,
  linkClaimAdvance,
  requestAdvanceRefund,
  sendAdvanceToRecovery,
  submitTravelAdvance,
  updateTravelAdvance,
  writeOffAdvance,
} from '@/lib/api-expenses';
import { requireStaffSession } from '@/lib/bff';
import type { Session } from '@/lib/session';

import { keyOf } from '../../settings/company-accounts/idempotency';
import { expenseErrorCode, expenseErrorMessage } from '../action-helpers';

const PATH = '/expenses/advances';

export type AdvanceActionResult =
  { ok: true; advance: TravelAdvanceDto } | { ok: false; message: string };

async function runAdvance(
  id: string | null,
  fn: (session: Session) => Promise<TravelAdvanceDto>,
  mapError?: (error: unknown) => string | undefined,
): Promise<AdvanceActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const advance = await fn(session);
    revalidatePath(PATH);
    if (id !== null) revalidatePath(`${PATH}/${id}`);
    return { ok: true, advance };
  } catch (error) {
    return { ok: false, message: mapError?.(error) ?? expenseErrorMessage(error) };
  }
}

export async function saveAdvanceDraftAction(input: {
  id: string | null;
  expectedVersion: number | null;
  advance: TravelAdvanceInput;
}): Promise<AdvanceActionResult> {
  const parsed = TravelAdvanceInputSchema.safeParse(input.advance);
  if (!parsed.success) {
    await requireStaffSession(PATH);
    return {
      ok: false,
      message: 'Fill in the purpose, destination, trip dates, amount and cost centre.',
    };
  }
  return runAdvance(
    null,
    (session) =>
      input.id === null
        ? createTravelAdvance(session, parsed.data)
        : updateTravelAdvance(session, input.id, {
            expectedVersion: input.expectedVersion ?? 0,
            advance: parsed.data,
          }),
    (error) => {
      if (expenseErrorCode(error) === 'no_employee_record')
        return 'You need an employee record to request an advance. Ask HR.';
      if (expenseErrorCode(error) === 'fx_rate_stale')
        return 'The exchange rate is out of date. Ask Finance to add a current rate.';
      return undefined;
    },
  );
}

export async function submitAdvanceAction(input: {
  id: string;
  expectedVersion: number;
  key: string;
}): Promise<AdvanceActionResult> {
  return runAdvance(input.id, (session) =>
    submitTravelAdvance(
      session,
      input.id,
      { expectedVersion: input.expectedVersion },
      keyOf(input.key),
    ),
  );
}

export async function cancelAdvanceAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<AdvanceActionResult> {
  return runAdvance(input.id, (session) =>
    cancelTravelAdvance(session, input.id, { expectedVersion: input.expectedVersion }),
  );
}

export async function requestRefundAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<AdvanceActionResult> {
  return runAdvance(input.id, (session) =>
    requestAdvanceRefund(session, input.id, { expectedVersion: input.expectedVersion }),
  );
}

export async function sendToRecoveryAction(input: {
  id: string;
  expectedVersion: number;
  reason: string;
}): Promise<AdvanceActionResult> {
  const reason = input.reason.trim();
  if (!reason) {
    await requireStaffSession(PATH);
    return { ok: false, message: 'Enter a reason.' };
  }
  return runAdvance(input.id, (session) =>
    sendAdvanceToRecovery(session, input.id, { expectedVersion: input.expectedVersion, reason }),
  );
}

export async function writeOffAction(input: {
  id: string;
  expectedVersion: number;
  amountNpr: string;
  reason: string;
  key: string;
}): Promise<AdvanceActionResult> {
  const reason = input.reason.trim();
  if (!reason) {
    await requireStaffSession(PATH);
    return { ok: false, message: 'Enter a reason.' };
  }
  return runAdvance(input.id, (session) =>
    writeOffAdvance(
      session,
      input.id,
      { expectedVersion: input.expectedVersion, amountNpr: input.amountNpr, reason },
      keyOf(input.key),
    ),
  );
}

export async function settleWithClaimAction(input: {
  advanceId: string;
}): Promise<{ ok: true; claimId: string } | { ok: false; message: string }> {
  const session = await requireStaffSession(PATH);
  try {
    const advance = await getTravelAdvance(session, input.advanceId);
    const claim = await createExpenseClaim(session, {
      purpose: `Settlement of ${advance.number}: ${advance.purpose}`.slice(0, 500),
      costCenterId: advance.costCenterId,
      ...(advance.projectId === null ? {} : { projectId: advance.projectId }),
    });
    await linkClaimAdvance(session, claim.id, {
      expectedVersion: claim.version,
      advanceId: advance.id,
    });
    revalidatePath('/expenses/claims');
    return { ok: true, claimId: claim.id };
  } catch (error) {
    return { ok: false, message: expenseErrorMessage(error) };
  }
}
