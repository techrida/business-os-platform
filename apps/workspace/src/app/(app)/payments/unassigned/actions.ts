'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import { assignDepositAccount } from '@/lib/api-bank';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { parseAccountChoice } from '../../accounting/bank/_lib/model';
import { bankFailure } from '../../accounting/bank/_lib/failure';
import type { ActionState } from '../../accounting/bank/_lib/state';

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export async function assignDepositAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = keyOf(form);
  const paymentId = text(form, 'paymentId');
  if (!isGuid(paymentId)) return { key, error: 'This form is out of date.', reload: true };
  const session = await requireStaffSession('/payments/unassigned');
  if (!hasGrant(await getGrants(session), 'payment.verify'))
    return { key, error: 'Your roles do not include this action.' };
  const expectedVersion = Number(text(form, 'expectedVersion'));
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1)
    return { key, error: 'This form is out of date.', reload: true };
  const account = parseAccountChoice(text(form, 'account'));
  if (!account) return { key, errors: { account: 'Choose an account.' } };
  try {
    await assignDepositAccount(
      session,
      paymentId,
      {
        expectedVersion,
        ...(account.kind === 'bank'
          ? { depositBankAccountId: account.id }
          : { depositCashAccountId: account.id }),
      },
      key,
    );
  } catch (error) {
    const failure = bankFailure(error);
    return {
      key: nextKey(error, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/payments/unassigned');
  return { key: randomUUID(), done: 'The receipt now names its deposit account.' };
}
