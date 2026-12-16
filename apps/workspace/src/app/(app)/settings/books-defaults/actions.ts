'use server';

import { randomUUID } from 'node:crypto';

import { SetPeriodPolicyBodySchema } from '@bos/contracts';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';

import { periodsFailure } from '@/app/(app)/accounting/periods/_lib/failure';
import type { PeriodFormState } from '@/app/(app)/accounting/periods/_lib/state';
import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { putSetting } from '@/lib/api-admin';
import { setPeriodPolicy } from '@/lib/api-gl-periods';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

const PATH = '/settings/books-defaults';

export async function setPeriodPolicyAction(
  _prev: PeriodFormState,
  form: FormData,
): Promise<PeriodFormState> {
  const session = await requireStaffSession(PATH);
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.period.close')) {
    return { key, error: 'Your roles do not include changing period settings.' };
  }

  const parsed = SetPeriodPolicyBodySchema.safeParse({
    expectedVersion: Number(form.get('expectedVersion')),
    lateDatePolicy: form.get('lateDatePolicy'),
  });
  if (!parsed.success) {
    return { key, error: 'Choose how documents dated in a closed month are handled.' };
  }

  try {
    await setPeriodPolicy(session, parsed.data, key);
  } catch (err) {
    const failure = periodsFailure(err, 'save');
    return { key: nextKey(err, key), error: failure.message, reload: failure.reload };
  }

  revalidatePath(PATH);
  return { key: randomUUID(), done: true };
}

const closeTargetDaysSchema = z.coerce.number().int().min(0).max(60);

export async function setCloseTargetDaysAction(
  _prev: PeriodFormState,
  form: FormData,
): Promise<PeriodFormState> {
  const session = await requireStaffSession(PATH);
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.period.close')) {
    return { key, error: 'Your roles do not include changing period settings.' };
  }
  const parsed = closeTargetDaysSchema.safeParse(form.get('days'));
  if (!parsed.success) {
    return { key, errors: { days: 'Enter a whole number of days from 0 to 60.' } };
  }
  const rawVersion = form.get('expectedVersion');
  const expectedVersion =
    typeof rawVersion === 'string' && rawVersion.trim() !== '' ? Number(rawVersion) : null;
  try {
    await putSetting(session, 'gl.period_close_target_days', parsed.data, expectedVersion);
  } catch (err) {
    const failure = periodsFailure(err, 'save');
    return { key: nextKey(err, key), error: failure.message, reload: failure.reload };
  }
  revalidatePath(PATH);
  return { key: randomUUID(), done: true };
}
