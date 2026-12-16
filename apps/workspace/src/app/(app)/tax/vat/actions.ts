'use server';

import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { keyOf } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import { putSetting } from '@/lib/api-admin';
import {
  amendTaxReturn,
  fileTaxReturn,
  openTaxReturn,
  prepareTaxReturn,
  recordTaxPayment,
} from '@/lib/api-tax-returns';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import type { Session } from '@/lib/session';

import { parseReason } from '../../procurement/orders/_lib/forms';
import type { ActionState } from '../../procurement/orders/_lib/state';
import { taxReturnFailure } from './_lib/failure';
import { readFileReturnForm, readTaxPaymentForm } from './_lib/forms';

const PATH = '/tax/vat';
const outOfDate = 'This form is out of date.';
const noPermission = 'Your roles do not include this action.';

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

const refused = (key: string, err: unknown): ActionState => {
  const failure = taxReturnFailure(err);
  return {
    key: failure.definite ? randomUUID() : key,
    error: failure.message,
    ...(failure.reload ? { reload: true } : {}),
  };
};

async function allowed(path: string, permissions: readonly Permission[]): Promise<Session | null> {
  const session = await requireStaffSession(path);
  const grants = await getGrants(session);
  return permissions.some((permission) => hasGrant(grants, permission)) ? session : null;
}

function revalidate(periodId?: string): void {
  revalidatePath(PATH);
  if (periodId !== undefined && isGuid(periodId)) revalidatePath(`${PATH}/${periodId}`);
}

export async function openReturnAction(prev: ActionState, form: FormData): Promise<ActionState> {
  const periodId = text(form, 'periodId');
  if (!isGuid(periodId)) return { key: prev.key, error: outOfDate, reload: true };
  const key = keyOf(form);
  const session = await allowed(`${PATH}/${periodId}`, ['tax.return.prepare']);
  if (session === null) return { key, error: noPermission };
  try {
    await openTaxReturn(session, { kind: 'vat', fiscalPeriodId: periodId }, key);
  } catch (err) {
    return refused(key, err);
  }
  revalidate(periodId);
  return { key: randomUUID(), done: 'The return was started.' };
}

export async function prepareReturnAction(prev: ActionState, form: FormData): Promise<ActionState> {
  const periodId = text(form, 'periodId');
  const taxReturnId = text(form, 'taxReturnId');
  if (!isGuid(periodId) || !isGuid(taxReturnId)) {
    return { key: prev.key, error: outOfDate, reload: true };
  }
  const key = keyOf(form);
  const session = await allowed(`${PATH}/${periodId}`, ['tax.return.prepare']);
  if (session === null) return { key, error: noPermission };
  try {
    await prepareTaxReturn(session, taxReturnId, Number(form.get('expectedVersion')), key);
  } catch (err) {
    return refused(key, err);
  }
  revalidate(periodId);
  return { key: randomUUID(), done: 'The figures were computed.' };
}

export async function fileReturnAction(prev: ActionState, form: FormData): Promise<ActionState> {
  const periodId = text(form, 'periodId');
  const taxReturnId = text(form, 'taxReturnId');
  if (!isGuid(periodId) || !isGuid(taxReturnId)) {
    return { key: prev.key, error: outOfDate, reload: true };
  }
  const key = keyOf(form);
  const session = await allowed(`${PATH}/${periodId}`, ['tax.return.file']);
  if (session === null) return { key, error: noPermission };
  const read = readFileReturnForm(form);
  if (!read.ok) return { key, errors: read.errors };
  try {
    await fileTaxReturn(session, taxReturnId, read.body, key);
  } catch (err) {
    return refused(key, err);
  }
  revalidate(periodId);
  return { key: randomUUID(), done: 'The filing was recorded.' };
}

export async function amendReturnAction(prev: ActionState, form: FormData): Promise<ActionState> {
  const periodId = text(form, 'periodId');
  const taxReturnId = text(form, 'taxReturnId');
  if (!isGuid(periodId) || !isGuid(taxReturnId)) {
    return { key: prev.key, error: outOfDate, reload: true };
  }
  const key = keyOf(form);
  const session = await allowed(`${PATH}/${periodId}`, ['tax.return.file']);
  if (session === null) return { key, error: noPermission };
  const reason = parseReason(text(form, 'reason'));
  if (!reason.ok) return { key, errors: { reason: reason.error } };
  try {
    await amendTaxReturn(
      session,
      taxReturnId,
      { expectedVersion: Number(form.get('expectedVersion')), reason: reason.data },
      key,
    );
  } catch (err) {
    return refused(key, err);
  }
  revalidate(periodId);
  return { key: randomUUID(), done: 'A new revision was started.' };
}

export async function recordTaxPaymentAction(
  prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const periodId = text(form, 'periodId');
  if (!isGuid(periodId)) return { key: prev.key, error: outOfDate, reload: true };
  const key = keyOf(form);
  const session = await allowed(`${PATH}/${periodId}`, ['tax.return.file']);
  if (session === null) return { key, error: noPermission };
  const read = readTaxPaymentForm(form);
  if (!read.ok) return { key, errors: read.errors };
  try {
    await recordTaxPayment(session, read.body, key);
  } catch (err) {
    return refused(key, err);
  }
  revalidate(periodId);
  revalidatePath('/payables/payouts');
  return {
    key: randomUUID(),
    done: 'The payment was recorded. A second person confirms it on the payment page.',
  };
}

export async function setVatFilingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const key = keyOf(form);
  const session = await allowed(PATH, ['settings.finance.write', 'admin.settings.write']);
  if (session === null) return { key, error: noPermission };
  const enabled = text(form, 'enabled') === 'true';
  const rawVersion = text(form, 'expectedVersion');
  try {
    await putSetting(
      session,
      'tax.vat_filing_enabled',
      enabled,
      rawVersion === '' ? undefined : Number(rawVersion),
    );
  } catch (err) {
    return refused(key, err);
  }
  revalidatePath(PATH);
  return { key: randomUUID(), done: enabled ? 'Filing is on.' : 'Filing is off.' };
}
