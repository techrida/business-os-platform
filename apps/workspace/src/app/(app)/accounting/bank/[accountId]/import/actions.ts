'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import {
  discardBankStatement,
  importBankStatement,
  saveBankImportProfile,
} from '@/lib/api-bank-statements';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { ActionState } from '../../../../procurement/orders/_lib/state';
import { statementFailure } from './_lib/failure';
import { readColumnMappingForm, readImportForm } from './_lib/forms';

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

const refusal = (key: string, error: unknown): ActionState => {
  const result = statementFailure(error);
  return {
    key: nextKey(error, key),
    error: result.message,
    ...(result.reload ? { reload: true } : {}),
  };
};

const noPermission = (key: string): ActionState => ({
  key,
  error: 'Your roles do not include importing statements.',
});

async function access(form: FormData) {
  const key = keyOf(form);
  const accountId = text(form, 'accountId');
  if (!isGuid(accountId)) {
    return { failed: { key, error: 'This form is out of date.', reload: true } as ActionState };
  }
  const session = await requireStaffSession(`/accounting/bank/${accountId}/import`);
  if (!(await getPermissionCheck(session))('bank.statement.import')) {
    return { failed: noPermission(key) };
  }
  return { key, accountId, session };
}

const importPath = (accountId: string) => `/accounting/bank/${accountId}/import`;

export async function saveColumnsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const found = await access(form);
  if ('failed' in found) return found.failed;
  const { key, accountId, session } = found;
  const parsed = readColumnMappingForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await saveBankImportProfile(session, accountId, parsed.body, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath('/accounting/bank/statements');
  revalidatePath(importPath(accountId));
  redirect(importPath(accountId));
}

export async function importStatementAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const found = await access(form);
  if ('failed' in found) return found.failed;
  const { key, accountId, session } = found;
  const parsed = readImportForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  if (!isGuid(parsed.id)) return { key, error: 'This form is out of date.', reload: true };
  try {
    await importBankStatement(session, parsed.id, parsed.body, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath('/accounting/bank/statements');
  revalidatePath(importPath(accountId));
  return { key: randomUUID(), done: 'The statement was imported.' };
}

export async function discardStatementAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const found = await access(form);
  if ('failed' in found) return found.failed;
  const { key, accountId, session } = found;
  const parsed = readImportForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  if (!isGuid(parsed.id)) return { key, error: 'This form is out of date.', reload: true };
  try {
    await discardBankStatement(session, parsed.id, parsed.body.expectedVersion, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath('/accounting/bank/statements');
  revalidatePath(importPath(accountId));
  redirect(importPath(accountId));
}
