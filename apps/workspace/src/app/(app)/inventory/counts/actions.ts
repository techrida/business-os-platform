'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import {
  cancelStockCount,
  createStockCount,
  putStockCountLines,
  reviewStockCount,
  startStockCount,
  submitStockCount,
} from '@/lib/api-stock-counts';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { countFailure, NO_COUNT_ACCESS } from './_lib/failure';
import { parseCountForm, parseCountLinesForm } from './_lib/forms';

export interface CountFormState {
  key: string;
  error?: string;
  saved?: true;
}

const PATH = '/inventory/counts';
const INCOMPLETE = 'This form is incomplete. Reload the page and try again.';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function versionOf(form: FormData): number | 'bad' {
  const raw = text(form, 'expectedVersion');
  const version = Number(raw);
  return raw !== '' && Number.isInteger(version) && version >= 1 ? version : 'bad';
}

const detailPath = (id: string) => `${PATH}/${encodeURIComponent(id)}`;

export async function createCountAction(
  _prev: CountFormState,
  form: FormData,
): Promise<CountFormState> {
  const key = keyOf(form);
  const session = await requireStaffSession(PATH + '/new');
  const allowed = await getPermissionCheck(session);
  if (!allowed('inventory.count.manage')) return { key, error: NO_COUNT_ACCESS };
  const parsed = parseCountForm(form);
  if (!parsed.ok) return { key, error: parsed.error };

  let id: string;
  try {
    id = (await createStockCount(session, parsed.body, key)).id;
  } catch (err) {
    return { key: nextKey(err, key), error: countFailure(err) };
  }
  revalidatePath(PATH);
  redirect(detailPath(id));
}

async function runVersionCommand(
  form: FormData,
  operation: 'start' | 'submit' | 'review' | 'cancel',
): Promise<CountFormState> {
  const id = text(form, 'countId');
  const key = keyOf(form);
  const expectedVersion = versionOf(form);
  if (!isGuid(id) || expectedVersion === 'bad') return { key, error: INCOMPLETE };
  const path = detailPath(id);
  const session = await requireStaffSession(path);
  const allowed = await getPermissionCheck(session);
  const permission = operation === 'submit' ? 'inventory.count.enter' : 'inventory.count.manage';
  if (!allowed(permission)) return { key, error: NO_COUNT_ACCESS };

  try {
    const body = { expectedVersion };
    if (operation === 'start') await startStockCount(session, id, body, key);
    else if (operation === 'submit') await submitStockCount(session, id, body, key);
    else if (operation === 'review') await reviewStockCount(session, id, body, key);
    else await cancelStockCount(session, id, body, key);
  } catch (err) {
    return { key: nextKey(err, key), error: countFailure(err) };
  }
  revalidatePath(path);
  revalidatePath(PATH);
  return { key: randomUUID(), saved: true };
}

export async function startCountAction(
  _prev: CountFormState,
  form: FormData,
): Promise<CountFormState> {
  return runVersionCommand(form, 'start');
}

export async function submitCountAction(
  _prev: CountFormState,
  form: FormData,
): Promise<CountFormState> {
  return runVersionCommand(form, 'submit');
}

export async function reviewCountAction(
  _prev: CountFormState,
  form: FormData,
): Promise<CountFormState> {
  return runVersionCommand(form, 'review');
}

export async function cancelCountAction(
  _prev: CountFormState,
  form: FormData,
): Promise<CountFormState> {
  return runVersionCommand(form, 'cancel');
}

export async function saveCountLinesAction(
  _prev: CountFormState,
  form: FormData,
): Promise<CountFormState> {
  const id = text(form, 'countId');
  const key = keyOf(form);
  if (!isGuid(id)) return { key, error: INCOMPLETE };
  const parsed = parseCountLinesForm(form);
  if (!parsed.ok) return { key, error: parsed.error };
  const path = detailPath(id);
  const session = await requireStaffSession(path);
  const allowed = await getPermissionCheck(session);
  if (!allowed('inventory.count.enter')) return { key, error: NO_COUNT_ACCESS };

  try {
    await putStockCountLines(session, id, parsed.body, key);
  } catch (err) {
    return { key: nextKey(err, key), error: countFailure(err) };
  }
  revalidatePath(path);
  return { key: randomUUID(), saved: true };
}
