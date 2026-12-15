'use server';

import {
  ErrorBodySchema,
  TravelAdvanceInputSchema,
  type AdvanceReasonBody,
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

import { keyOf } from '../../settings/company-accounts/idempotency';

const PATH = '/expenses/advances';
const FALLBACK = 'Something went wrong. Try again.';

function bodyOf(error: unknown) {
  if (typeof error === 'object' && error !== null && 'body' in error)
    return ErrorBodySchema.safeParse(error.body).data?.error;
  return undefined;
}
const codeOf = (error: unknown): string | undefined => bodyOf(error)?.code;
const messageOf = (error: unknown): string => bodyOf(error)?.message ?? FALLBACK;

export type AdvanceActionResult =
  { ok: true; advance: TravelAdvanceDto } | { ok: false; message: string };

export async function saveAdvanceDraftAction(input: {
  id: string | null;
  expectedVersion: number | null;
  advance: TravelAdvanceInput;
}): Promise<AdvanceActionResult> {
  const session = await requireStaffSession(PATH);
  const parsed = TravelAdvanceInputSchema.safeParse(input.advance);
  if (!parsed.success)
    return {
      ok: false,
      message: 'Fill in the purpose, destination, trip dates, amount and cost centre.',
    };
  try {
    const advance =
      input.id === null
        ? await createTravelAdvance(session, parsed.data)
        : await updateTravelAdvance(session, input.id, {
            expectedVersion: input.expectedVersion ?? 0,
            advance: parsed.data,
          });
    revalidatePath(PATH);
    return { ok: true, advance };
  } catch (error) {
    if (codeOf(error) === 'no_employee_record')
      return { ok: false, message: 'You need an employee record to request an advance. Ask HR.' };
    if (codeOf(error) === 'fx_rate_stale')
      return {
        ok: false,
        message: 'The exchange rate is out of date. Ask Finance to add a current rate.',
      };
    return { ok: false, message: messageOf(error) };
  }
}

export async function submitAdvanceAction(input: {
  id: string;
  expectedVersion: number;
  key: string;
}): Promise<AdvanceActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const advance = await submitTravelAdvance(
      session,
      input.id,
      { expectedVersion: input.expectedVersion },
      keyOf(input.key),
    );
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${input.id}`);
    return { ok: true, advance };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}

export async function cancelAdvanceAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<AdvanceActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const advance = await cancelTravelAdvance(session, input.id, {
      expectedVersion: input.expectedVersion,
    });
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${input.id}`);
    return { ok: true, advance };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}

export async function requestRefundAction(input: {
  id: string;
  expectedVersion: number;
}): Promise<AdvanceActionResult> {
  const session = await requireStaffSession(PATH);
  try {
    const advance = await requestAdvanceRefund(session, input.id, {
      expectedVersion: input.expectedVersion,
    });
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${input.id}`);
    return { ok: true, advance };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}

export async function sendToRecoveryAction(input: {
  id: string;
  expectedVersion: number;
  reason: string;
}): Promise<AdvanceActionResult> {
  const session = await requireStaffSession(PATH);
  const reason = input.reason.trim();
  if (!reason) return { ok: false, message: 'Enter a reason.' };
  const body: AdvanceReasonBody = { expectedVersion: input.expectedVersion, reason };
  try {
    const advance = await sendAdvanceToRecovery(session, input.id, body);
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${input.id}`);
    return { ok: true, advance };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}

export async function writeOffAction(input: {
  id: string;
  expectedVersion: number;
  amountNpr: string;
  reason: string;
  key: string;
}): Promise<AdvanceActionResult> {
  const session = await requireStaffSession(PATH);
  const reason = input.reason.trim();
  if (!reason) return { ok: false, message: 'Enter a reason.' };
  try {
    const advance = await writeOffAdvance(
      session,
      input.id,
      { expectedVersion: input.expectedVersion, amountNpr: input.amountNpr, reason },
      keyOf(input.key),
    );
    revalidatePath(PATH);
    revalidatePath(`${PATH}/${input.id}`);
    return { ok: true, advance };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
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
    return { ok: false, message: messageOf(error) };
  }
}
