'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import {
  createFiscalYear,
  hardClosePeriod,
  reopenPeriod,
  requestPeriodReopen,
  softClosePeriod,
} from '@/lib/api-gl-periods';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { periodsFailure } from './_lib/failure';
import {
  parseCreateFiscalYear,
  parseHardClosePeriod,
  parsePeriodVersion,
  parseReopenPeriod,
} from './_lib/forms';
import type { PeriodFormState } from './_lib/state';

const PATH = '/accounting/periods';

type Result = { ok: true } | { errors: Record<string, string> };

async function perform(
  form: FormData,
  write: (session: Session, key: string) => Promise<Result>,
): Promise<PeriodFormState> {
  const session = await requireStaffSession(PATH);
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.period.close')) {
    return { key, error: 'Your roles do not include closing periods.' };
  }
  let result: Result;
  try {
    result = await write(session, key);
  } catch (err) {
    const failure = periodsFailure(err, 'save');
    return { key: nextKey(err, key), error: failure.message, reload: failure.reload };
  }
  if ('errors' in result) return { key, errors: result.errors };
  revalidatePath(PATH);
  return { key: randomUUID(), done: true };
}

export async function createFiscalYearAction(_prev: PeriodFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseCreateFiscalYear(form);
    if (!parsed.ok) return parsed;
    await createFiscalYear(session, parsed.data, key);
    return { ok: true };
  });
}

export async function softClosePeriodAction(_prev: PeriodFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parsePeriodVersion(form);
    if (!parsed.ok) return parsed;
    await softClosePeriod(session, parsed.data.id, parsed.data.expectedVersion, key);
    return { ok: true };
  });
}

export async function reopenPeriodAction(_prev: PeriodFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseReopenPeriod(form);
    if (!parsed.ok) return parsed;
    await reopenPeriod(session, parsed.id, parsed.data, key);
    return { ok: true };
  });
}

export async function hardClosePeriodAction(_prev: PeriodFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseHardClosePeriod(form);
    if (!parsed.ok) return parsed;
    await hardClosePeriod(session, parsed.id, parsed.data, key);
    return { ok: true };
  });
}

export async function requestPeriodReopenAction(_prev: PeriodFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseReopenPeriod(form);
    if (!parsed.ok) return parsed;
    await requestPeriodReopen(session, parsed.id, parsed.data, key);
    return { ok: true };
  });
}
