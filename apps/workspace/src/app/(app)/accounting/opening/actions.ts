'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { commitOpeningImport, createOpeningJournal } from '@/lib/api-gl-opening';
import { submitManualJournal } from '@/lib/api-gl-manual-journals';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { openingFailure } from './_lib/failure';
import { parseId, parseIdVersion, parseOpeningJournal } from './_lib/forms';
import type { OpeningFormState } from './_lib/state';

const PATH = '/accounting/opening';
const NO_PREPARE = 'Your roles do not include opening balances.';

async function mayPrepare(
  session: Awaited<ReturnType<typeof requireStaffSession>>,
): Promise<boolean> {
  return (await getPermissionCheck(session))('gl.journal.prepare');
}

export async function createOpeningJournalAction(
  _previous: OpeningFormState,
  form: FormData,
): Promise<OpeningFormState> {
  const key = keyOf(form);
  const session = await requireStaffSession(PATH);
  if (!(await mayPrepare(session))) return { key, error: NO_PREPARE };
  const parsed = parseOpeningJournal(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await createOpeningJournal(session, parsed.data, key);
  } catch (err) {
    const failure = openingFailure(err, 'save');
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath(PATH);
  return { key: randomUUID(), done: true };
}

export async function submitOpeningJournalAction(
  _previous: OpeningFormState,
  form: FormData,
): Promise<OpeningFormState> {
  const key = keyOf(form);
  const parsed = parseIdVersion(form);
  if (!parsed.ok) return { key, errors: parsed.errors, reload: true };
  const session = await requireStaffSession(PATH);
  if (!(await mayPrepare(session))) return { key, error: NO_PREPARE };
  try {
    await submitManualJournal(session, parsed.id, parsed.expectedVersion, key);
  } catch (err) {
    const failure = openingFailure(err, 'submit');
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath(PATH);
  revalidatePath(`/accounting/manual-journals/${parsed.id}`);
  return { key: randomUUID(), done: true };
}

export async function commitOpeningImportAction(
  _previous: OpeningFormState,
  form: FormData,
): Promise<OpeningFormState> {
  const key = keyOf(form);
  const parsed = parseId(form);
  if (!parsed.ok) return { key, errors: parsed.errors, reload: true };
  const session = await requireStaffSession(PATH);
  if (!(await mayPrepare(session))) return { key, error: NO_PREPARE };
  try {
    await commitOpeningImport(session, parsed.id);
  } catch (err) {
    const failure = openingFailure(err, 'commit');
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath(PATH);
  return { key: randomUUID(), done: true };
}
