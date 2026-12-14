'use server';

import { randomUUID } from 'node:crypto';

import { ApplyVendorAdvanceBodySchema } from '@bos/contracts';
import { postedAmount } from '@bos/locale';
import { revalidatePath } from 'next/cache';

import { keyOf } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import { ApiError } from '@/lib/api';
import { applyVendorAdvance } from '@/lib/api-payouts';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import type { ActionState } from './_lib/state';

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

const FIELD_ERRORS: Record<string, string> = {
  ADVANCE_OVER_ALLOCATION: 'This is more than the advance or the bill has left.',
  ADVANCE_CURRENCY_MISMATCH: 'The advance and the bill are in different currencies.',
  BILL_NOT_PAYABLE: 'This bill cannot be settled now.',
};

function apiCode(error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const body = error.body as { error?: { code?: unknown } } | null | undefined;
  return typeof body?.error?.code === 'string' ? body.error.code : undefined;
}

export async function applyVendorAdvanceAction(
  prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const advanceItemId = text(form, 'advanceItemId');
  const payoutId = text(form, 'payoutId');
  if (!isGuid(advanceItemId) || !isGuid(payoutId))
    return { key: prev.key, error: 'This form is out of date.', reload: true };
  const key = keyOf(form);
  const session = await requireStaffSession(`/payables/payouts/${payoutId}`);
  if (!hasGrant(await getGrants(session), 'payables.payout.record'))
    return { key, error: 'Your roles do not include this action.' };
  const parsed = ApplyVendorAdvanceBodySchema.safeParse({
    billOpenItemId: text(form, 'billOpenItemId'),
    amount: postedAmount(text(form, 'amount')),
  });
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === 'billOpenItemId') errors.billOpenItemId = 'Choose a bill.';
      if (field === 'amount')
        errors.amount = 'Enter an amount above zero, with up to two decimal places.';
    }
    return { key, errors };
  }
  try {
    await applyVendorAdvance(session, advanceItemId, parsed.data, key);
  } catch (error) {
    const code = apiCode(error);
    if (code && FIELD_ERRORS[code]) return { key: randomUUID(), error: FIELD_ERRORS[code] };
    return {
      key,
      error: 'The advance could not be set against the bill. Reload the page and try again.',
      reload: true,
    };
  }
  revalidatePath(`/payables/payouts/${payoutId}`);
  return { key: randomUUID(), done: 'The advance was set against the bill.' };
}
