'use server';

import { randomUUID } from 'node:crypto';

import { RegisterChequeBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import {
  bounceCheque,
  cancelCheque,
  clearCheque,
  confirmBankEntry,
  recordBankEntry,
  registerCheque,
  reverseBankEntry,
} from '@/lib/api-bank';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { parseReason } from '../../procurement/orders/_lib/forms';
import { bankFailure } from './_lib/failure';
import { readBankEntryForm } from './_lib/model';
import type { ActionState } from './_lib/state';

const BANK_PATH = '/accounting/bank';
const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};
const number = (form: FormData, name: string): number => Number(text(form, name));
const validVersion = (form: FormData): number | null => {
  const value = number(form, 'expectedVersion');
  return Number.isInteger(value) && value > 0 ? value : null;
};
const refusal = (key: string, error: unknown): ActionState => {
  const result = bankFailure(error);
  return {
    key: nextKey(error, key),
    error: result.message,
    ...(result.reload ? { reload: true } : {}),
  };
};
const noPermission = (key: string): ActionState => ({
  key,
  error: 'Your roles do not include this action.',
});

async function can(permission: string, path: string) {
  const session = await requireStaffSession(path);
  const grants = await getGrants(session);
  return { session, allowed: hasGrant(grants, permission as Parameters<typeof hasGrant>[1]) };
}

export async function recordBankEntryAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = keyOf(form);
  const access = await can('bank.entry.record', BANK_PATH);
  if (!access.allowed) return noPermission(key);
  const parsed = readBankEntryForm(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await recordBankEntry(access.session, parsed.body, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath(BANK_PATH);
  return { key: randomUUID(), done: 'The entry was recorded. A second person must confirm it.' };
}

export async function confirmBankEntryAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = keyOf(form);
  const id = text(form, 'entryId');
  if (!isGuid(id)) return { key, error: 'This form is out of date.', reload: true };
  const access = await can('bank.entry.confirm', BANK_PATH);
  if (!access.allowed) return noPermission(key);
  const expectedVersion = validVersion(form);
  if (expectedVersion === null) return { key, error: 'This form is out of date.', reload: true };
  const soleEligibleReason = text(form, 'soleEligibleReason');
  try {
    await confirmBankEntry(
      access.session,
      id,
      { expectedVersion, ...(soleEligibleReason ? { soleEligibleReason } : {}) },
      key,
    );
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath(BANK_PATH);
  return { key: randomUUID(), done: 'The entry was confirmed and numbered.' };
}

export async function reverseBankEntryAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = keyOf(form);
  const id = text(form, 'entryId');
  if (!isGuid(id)) return { key, error: 'This form is out of date.', reload: true };
  const access = await can('bank.entry.confirm', BANK_PATH);
  if (!access.allowed) return noPermission(key);
  const expectedVersion = validVersion(form);
  if (expectedVersion === null) return { key, error: 'This form is out of date.', reload: true };
  const reason = parseReason(text(form, 'reason'));
  if (!reason.ok) return { key, errors: { reason: reason.error } };
  try {
    await reverseBankEntry(access.session, id, { expectedVersion, reason: reason.data }, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath(BANK_PATH);
  return { key: randomUUID(), done: 'The entry was reversed.' };
}

export async function registerChequeAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = keyOf(form);
  const accountId = text(form, 'bankAccountId');
  if (!isGuid(accountId)) return { key, error: 'This form is out of date.', reload: true };
  const access = await can('bank.entry.record', BANK_PATH);
  if (!access.allowed) return noPermission(key);
  const parsed = RegisterChequeBodySchema.safeParse({
    direction: text(form, 'direction'),
    bankAccountId: accountId,
    chequeNo: text(form, 'chequeNo'),
    chequeDate: text(form, 'chequeDate'),
    amount: text(form, 'amount'),
    currency: text(form, 'currency'),
    partyName: text(form, 'partyName'),
  });
  if (!parsed.success) return { key, errors: { chequeNo: 'Check the cheque details.' } };
  try {
    await registerCheque(access.session, parsed.data, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath(BANK_PATH);
  revalidatePath(`${BANK_PATH}/${encodeURIComponent(accountId)}`);
  return { key: randomUUID(), done: 'The cheque was registered.' };
}

async function chequeCommand(
  form: FormData,
  permission: 'bank.entry.record' | 'bank.entry.confirm',
  run: (
    session: Awaited<ReturnType<typeof requireStaffSession>>,
    id: string,
    version: number,
    key: string,
  ) => Promise<unknown>,
  done: string,
): Promise<ActionState> {
  const key = keyOf(form);
  const id = text(form, 'chequeId');
  const accountId = text(form, 'accountId');
  if (!isGuid(id) || !isGuid(accountId))
    return { key, error: 'This form is out of date.', reload: true };
  const access = await can(permission, `${BANK_PATH}/${accountId}`);
  if (!access.allowed) return noPermission(key);
  const expectedVersion = validVersion(form);
  if (expectedVersion === null) return { key, error: 'This form is out of date.', reload: true };
  try {
    await run(access.session, id, expectedVersion, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath(BANK_PATH);
  revalidatePath(`${BANK_PATH}/${encodeURIComponent(accountId)}`);
  return { key: randomUUID(), done };
}

export async function clearChequeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const clearedOn = text(form, 'clearedOn');
  return chequeCommand(
    form,
    'bank.entry.record',
    (session, id, expectedVersion, key) =>
      clearCheque(session, id, { expectedVersion, clearedOn }, key),
    'The cheque was marked cleared.',
  );
}

export async function cancelChequeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const key = keyOf(form);
  const id = text(form, 'chequeId');
  const accountId = text(form, 'accountId');
  if (!isGuid(id) || !isGuid(accountId))
    return { key, error: 'This form is out of date.', reload: true };
  const access = await can('bank.entry.record', `${BANK_PATH}/${accountId}`);
  if (!access.allowed) return noPermission(key);
  const expectedVersion = validVersion(form);
  if (expectedVersion === null) return { key, error: 'This form is out of date.', reload: true };
  const status = text(form, 'status');
  const reason = parseReason(text(form, 'reason'));
  if (status !== 'cancelled' && status !== 'stale')
    return { key, errors: { status: 'Choose Cancelled or Stale.' } };
  if (!reason.ok) return { key, errors: { reason: reason.error } };
  try {
    await cancelCheque(access.session, id, { expectedVersion, status, reason: reason.data }, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath(BANK_PATH);
  revalidatePath(`${BANK_PATH}/${encodeURIComponent(accountId)}`);
  return { key: randomUUID(), done: 'The cheque was updated.' };
}

export async function bounceChequeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const key = keyOf(form);
  const id = text(form, 'chequeId');
  const accountId = text(form, 'accountId');
  if (!isGuid(id) || !isGuid(accountId))
    return { key, error: 'This form is out of date.', reload: true };
  const access = await can('bank.entry.confirm', `${BANK_PATH}/${accountId}`);
  if (!access.allowed) return noPermission(key);
  const expectedVersion = validVersion(form);
  if (expectedVersion === null) return { key, error: 'This form is out of date.', reload: true };
  const reason = parseReason(text(form, 'reason'));
  if (!reason.ok) return { key, errors: { reason: reason.error } };
  try {
    await bounceCheque(access.session, id, { expectedVersion, reason: reason.data }, key);
  } catch (error) {
    return refusal(key, error);
  }
  revalidatePath(BANK_PATH);
  revalidatePath(`${BANK_PATH}/${encodeURIComponent(accountId)}`);
  return { key: randomUUID(), done: 'The cheque was marked bounced.' };
}
