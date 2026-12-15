'use server';

import { CreateCashAccountBodySchema, ErrorBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { createCashAccount, markPayrollAccount, retireCashAccount } from '@/lib/api-bank';
import { getGrants, hasGrant } from '@/lib/grants';

import { describeError } from '../admin-errors';
import { fail, ok, type ActionState } from '../action-state';
import { requireSection } from '../guard';
import { keyOf } from './idempotency';

const PATH = '/settings/company-accounts';
const Id = z.guid();
const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};
const errorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null || !('body' in error)) return undefined;
  const parsed = ErrorBodySchema.safeParse(error.body);
  return parsed.success ? parsed.data.error.code : undefined;
};

export async function createCashAccountAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('company-accounts');
  const fields = { name: text(formData, 'name'), currency: text(formData, 'currency') };
  const parsed = CreateCashAccountBodySchema.safeParse(fields);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? '');
      fieldErrors[field] =
        field === 'name'
          ? fields.name
            ? 'Keep the name to 120 characters or fewer.'
            : 'Enter a name.'
          : 'Choose a currency.';
    }
    return { ...fail(Object.values(fieldErrors).join('\n'), fields), fieldErrors };
  }
  try {
    await createCashAccount(session, parsed.data, keyOf(formData.get('idempotencyKey')));
  } catch (error) {
    const message =
      errorCode(error) === 'cash_account_name_taken'
        ? 'Another cash account already has this name.'
        : describeError(error, 'add cash accounts');
    return fail(message, fields);
  }
  revalidatePath(PATH);
  return ok(`Added ${parsed.data.name}.`);
}

export async function retireCashAccountAction(
  id: string,
  expectedVersion: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('company-accounts');
  const parsedId = Id.safeParse(id);
  if (!parsedId.success) return fail('That cash account could not be found. Reload the page.');
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1)
    return fail('This cash account changed. Reload the page.');
  try {
    const row = await retireCashAccount(
      session,
      parsedId.data,
      { expectedVersion },
      keyOf(idempotencyKey),
    );
    revalidatePath(PATH);
    return ok(`Retired ${row.name}.`);
  } catch (error) {
    const message =
      errorCode(error) === 'cash_account_has_balance'
        ? 'This cash account still holds money. Move it out first.'
        : describeError(error, 'retire cash accounts');
    return fail(message);
  }
}

export async function markPayrollAccountAction(
  id: string,
  isPayrollAccount: boolean,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('company-accounts');
  if (!hasGrant(await getGrants(session), 'payroll.payout.read'))
    return fail('Only a holder of the payroll permission can change this mark.');
  const parsedId = Id.safeParse(id);
  if (!parsedId.success) return fail('That bank account could not be found. Reload the page.');
  try {
    const row = await markPayrollAccount(
      session,
      parsedId.data,
      { isPayrollAccount },
      keyOf(idempotencyKey),
    );
    revalidatePath(PATH);
    return ok(
      isPayrollAccount
        ? `${row.name} is now a payroll account.`
        : `${row.name} is no longer a payroll account.`,
    );
  } catch (error) {
    return fail(describeError(error, 'change payroll account marks'));
  }
}
