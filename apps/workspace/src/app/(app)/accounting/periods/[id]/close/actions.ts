'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import type { PeriodFormState } from '@/app/(app)/accounting/periods/_lib/state';
import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { closeFiscalYear, signCloseItem, waiveCloseItem } from '@/lib/api-gl-close';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { closeFailure } from './_lib/failure';
import { parseSignForm, parseWaiveForm, parseYearCloseForm } from './_lib/forms';

const PATH = '/settings/books-defaults';

async function perform(
  form: FormData,
  periodId: string | null,
  write: (
    session: Session,
    key: string,
  ) => Promise<{
    periodId: string;
  }>,
): Promise<PeriodFormState> {
  const session = await requireStaffSession(PATH);
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.period.close')) {
    return { key, error: 'Your roles do not include closing periods.' };
  }
  let targetPeriodId = periodId;
  try {
    const result = await write(session, key);
    targetPeriodId = result.periodId;
  } catch (err) {
    const failure = closeFailure(err, 'save');
    if (targetPeriodId) revalidatePath(`/accounting/periods/${targetPeriodId}/close`);
    return { key: nextKey(err, key), error: failure.message, reload: failure.reload };
  }
  revalidatePath(`/accounting/periods/${targetPeriodId}/close`);
  revalidatePath('/accounting/periods');
  return { key: randomUUID(), done: true };
}

export async function signCloseItemAction(
  _prev: PeriodFormState,
  form: FormData,
): Promise<PeriodFormState> {
  const parsed = parseSignForm(form);
  if (!parsed.ok) return { key: keyOf(form), errors: parsed.errors };
  return perform(form, parsed.data.periodId, async (session, key) => {
    await signCloseItem(session, parsed.data.periodId, parsed.data.key, parsed.data.body, key);
    return { periodId: parsed.data.periodId };
  });
}

export async function waiveCloseItemAction(
  _prev: PeriodFormState,
  form: FormData,
): Promise<PeriodFormState> {
  const parsed = parseWaiveForm(form);
  if (!parsed.ok) return { key: keyOf(form), errors: parsed.errors };
  return perform(form, parsed.data.periodId, async (session, key) => {
    await waiveCloseItem(session, parsed.data.periodId, parsed.data.key, parsed.data.body, key);
    return { periodId: parsed.data.periodId };
  });
}

export async function closeFiscalYearAction(
  _prev: PeriodFormState,
  form: FormData,
): Promise<PeriodFormState> {
  const parsed = parseYearCloseForm(form);
  if (!parsed.ok) return { key: keyOf(form), errors: parsed.errors };
  return perform(form, parsed.data.periodId, async (session, key) => {
    await closeFiscalYear(session, parsed.data.yearId, parsed.data.body, key);
    return { periodId: parsed.data.periodId };
  });
}
