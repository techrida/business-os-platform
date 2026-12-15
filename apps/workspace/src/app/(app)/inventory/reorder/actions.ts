'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { getGrants, hasGrant } from '@/lib/grants';
import { requireStaffSession } from '@/lib/bff';
import { putReorderRule, raiseReorderPurchaseRequest } from '@/lib/api-reorder';

import { reorderFailure } from './_lib/failure';
import { parseRaiseRequestForm, parseReorderRuleForm } from './_lib/forms';

export interface ReorderFormState {
  key: string;
  error?: string;
  fieldErrors?: Record<string, string>;
  done?: boolean;
}

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export async function saveReorderRuleAction(
  _previous: ReorderFormState,
  form: FormData,
): Promise<ReorderFormState> {
  const key = keyOf(form);
  const parsed = parseReorderRuleForm(form);
  if (!parsed.ok) return { key, fieldErrors: parsed.fieldErrors };
  const session = await requireStaffSession('/inventory/reorder');
  if (!hasGrant(await getGrants(session), 'inventory.reorder.manage'))
    return { key, error: 'Your roles do not allow this.' };
  try {
    await putReorderRule(session, parsed.body, key);
  } catch (error) {
    return { key: nextKey(error, key), error: reorderFailure(error) };
  }
  revalidatePath('/inventory/reorder');
  return { key: randomUUID(), done: true };
}

export async function raiseReorderRequestAction(
  _previous: ReorderFormState,
  form: FormData,
): Promise<ReorderFormState> {
  const key = keyOf(form);
  const alertId = text(form, 'alertId');
  if (!/^[0-9a-f-]{36}$/i.test(alertId))
    return { key, error: 'This form is incomplete. Reload the page and try again.' };
  const parsed = parseRaiseRequestForm(form);
  if (!parsed.ok) return { key, fieldErrors: parsed.fieldErrors };
  const session = await requireStaffSession('/inventory/reorder');
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'inventory.reorder.manage') || !hasGrant(grants, 'procurement.pr.create'))
    return { key, error: 'Your roles do not allow this.' };
  let result: { purchaseRequestId: string };
  try {
    result = await raiseReorderPurchaseRequest(session, alertId, parsed.body, key);
  } catch (error) {
    return { key: nextKey(error, key), error: reorderFailure(error) };
  }
  revalidatePath('/inventory/reorder');
  redirect(`/procurement/requests/${encodeURIComponent(result.purchaseRequestId)}`);
}
