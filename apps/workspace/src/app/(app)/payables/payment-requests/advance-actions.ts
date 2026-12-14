'use server';

import { randomUUID } from 'node:crypto';

import { ErrorBodySchema, RequestPaymentBodySchema } from '@bos/contracts';
import { postedAmount } from '@bos/locale';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf } from '@/components/p2/crm/idempotency';
import { ApiError } from '@/lib/api';
import { createPaymentRequest } from '@/lib/api-payables';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import type { ActionState } from '../../procurement/orders/_lib/state';
import { paymentRequestFailure, paymentRequestFieldError } from './failure';

const BASE = '/payables/payment-requests';
const noPermission =
  'Your roles do not allow payment requests. Ask an administrator if you need access.';
const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};
const ADVANCE_MESSAGES: Record<string, string> = {
  ADVANCE_EXCEEDS_ORDER_PERCENT: 'This is more than the order allows in advance.',
  ADVANCE_ORDER_REQUIRED: 'This purchase order cannot take an advance now.',
  CURRENCY_MISMATCH: "The advance must be in the order's currency.",
};

export async function createAdvanceRequestAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = keyOf(form);
  const session = await requireStaffSession(`${BASE}/new-advance`);
  if (!hasGrant(await getGrants(session), 'payables.payment.request')) {
    return { key, error: noPermission };
  }
  const body = {
    vendorPartyId: text(form, 'vendorPartyId'),
    paymentType: 'advance',
    purchaseOrderId: text(form, 'purchaseOrderId'),
    currency: text(form, 'currency'),
    fromBankAccountId: text(form, 'fromBankAccountId'),
    allocations: [],
    advanceAmount: postedAmount(text(form, 'advanceAmount')),
  };
  const parsed = RequestPaymentBodySchema.safeParse(body);
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path.at(-1);
      errors[issue.path.join('.')] =
        field === 'advanceAmount'
          ? 'Enter an amount above zero, with up to two decimal places.'
          : field === 'purchaseOrderId'
            ? 'Choose a purchase order.'
            : field === 'fromBankAccountId'
              ? 'Choose the bank account to pay from.'
              : 'This form is incomplete. Reload the page and try again.';
    }
    return { key, errors };
  }

  let id: string;
  try {
    id = (await createPaymentRequest(session, parsed.data, key)).id;
  } catch (err) {
    const field = paymentRequestFieldError(err);
    if (field !== undefined) return { key: randomUUID(), errors: { [field.field]: field.message } };
    const failure = paymentRequestFailure(err);
    const parsedError =
      err instanceof ApiError ? ErrorBodySchema.safeParse(err.body) : undefined;
    const code = parsedError?.success ? parsedError.data.error.code : undefined;
    return {
      key: failure.definite ? randomUUID() : key,
      error: (code === undefined ? undefined : ADVANCE_MESSAGES[code]) ?? failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath(BASE);
  redirect(`${BASE}/${encodeURIComponent(id)}`);
}
