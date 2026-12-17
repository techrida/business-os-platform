'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { keyOf } from '@/components/p2/crm/idempotency';
import { recordEmployeePayout } from '@/lib/api-employee-payouts';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { employeePayoutFailure } from './_lib/failure';
import { readEmployeePaymentForm } from './_lib/forms';
import type { ActionState } from '../payouts/_lib/state';

export async function recordEmployeePaymentAction(
  prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const session = await requireStaffSession('/payables/employees');
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('payables.payout.record')) {
    return { key, error: 'Your roles do not include employee payments.' };
  }
  const parsed = readEmployeePaymentForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  let payout: Awaited<ReturnType<typeof recordEmployeePayout>>;
  try {
    payout = await recordEmployeePayout(session, parsed.body, key);
  } catch (err) {
    const failure = employeePayoutFailure(err);
    return {
      key: failure.definite ? randomUUID() : key,
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/payables/employees');
  revalidatePath('/payables/payouts');
  return {
    key: randomUUID(),
    done:
      payout.direction === 'collect'
        ? 'The money received was recorded. A second person must confirm it.'
        : 'The payment was recorded. A second person must confirm it.',
  };
}
