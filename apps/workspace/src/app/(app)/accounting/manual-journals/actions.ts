'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import {
  createManualJournal,
  discardManualJournal,
  reverseManualJournal,
  submitManualJournal,
  updateManualJournal,
} from '@/lib/api-gl-manual-journals';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { manualJournalFailure, type ManualJournalOp } from './_lib/failure';
import {
  parseManualJournal,
  parseReverse,
  parseUpdateManualJournal,
  parseVersionAction,
} from './_lib/forms';
import type { ManualJournalFormState } from './_lib/state';

const NO_PREPARE = 'Your roles do not include preparing manual journals.';

async function mayPrepare(
  session: Awaited<ReturnType<typeof requireStaffSession>>,
): Promise<boolean> {
  return (await getPermissionCheck(session))('gl.journal.prepare');
}

export async function createManualJournalAction(
  _prev: ManualJournalFormState,
  form: FormData,
): Promise<ManualJournalFormState> {
  const session = await requireStaffSession('/accounting/manual-journals/new');
  const key = keyOf(form);
  if (!(await mayPrepare(session))) return { key, error: NO_PREPARE };
  const parsed = parseManualJournal(form);
  if (!parsed.ok) return { key, errors: parsed.errors };

  let id: string;
  try {
    id = (await createManualJournal(session, parsed.data, key)).id;
  } catch (err) {
    const failure = manualJournalFailure(err, 'save');
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/accounting/manual-journals');
  redirect(`/accounting/manual-journals/${encodeURIComponent(id)}`);
}

export async function updateManualJournalAction(
  _prev: ManualJournalFormState,
  form: FormData,
): Promise<ManualJournalFormState> {
  const key = keyOf(form);
  const parsed = parseUpdateManualJournal(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  const session = await requireStaffSession(`/accounting/manual-journals/${parsed.id}`);
  if (!(await mayPrepare(session))) return { key, error: NO_PREPARE };

  try {
    await updateManualJournal(session, parsed.id, parsed.data, key);
  } catch (err) {
    const failure = manualJournalFailure(err, 'save');
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/accounting/manual-journals');
  revalidatePath(`/accounting/manual-journals/${parsed.id}`);
  return { key: randomUUID(), done: true, id: parsed.id };
}

async function runVersionAction(
  form: FormData,
  op: Extract<ManualJournalOp, 'submit' | 'discard'>,
): Promise<ManualJournalFormState> {
  const key = keyOf(form);
  const parsed = parseVersionAction(form);
  if (!parsed.ok) return { key, errors: parsed.errors, reload: true };
  const session = await requireStaffSession(`/accounting/manual-journals/${parsed.id}`);
  if (!(await mayPrepare(session))) return { key, error: NO_PREPARE };
  try {
    if (op === 'submit') {
      await submitManualJournal(session, parsed.id, parsed.expectedVersion, key);
    } else {
      await discardManualJournal(session, parsed.id, parsed.expectedVersion, key);
    }
  } catch (err) {
    const failure = manualJournalFailure(err, op);
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/accounting/manual-journals');
  revalidatePath(`/accounting/manual-journals/${parsed.id}`);
  return { key: randomUUID(), done: true, id: parsed.id };
}

export async function submitManualJournalAction(
  _prev: ManualJournalFormState,
  form: FormData,
): Promise<ManualJournalFormState> {
  return runVersionAction(form, 'submit');
}

export async function discardManualJournalAction(
  _prev: ManualJournalFormState,
  form: FormData,
): Promise<ManualJournalFormState> {
  return runVersionAction(form, 'discard');
}

export async function reverseManualJournalAction(
  _prev: ManualJournalFormState,
  form: FormData,
): Promise<ManualJournalFormState> {
  const key = keyOf(form);
  const parsed = parseReverse(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  const session = await requireStaffSession(`/accounting/manual-journals/${parsed.id}`);
  if (!(await mayPrepare(session))) return { key, error: NO_PREPARE };
  let newId: string;
  try {
    newId = (await reverseManualJournal(session, parsed.id, parsed.data, key)).id;
  } catch (err) {
    const failure = manualJournalFailure(err, 'reverse');
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/accounting/manual-journals');
  revalidatePath(`/accounting/manual-journals/${parsed.id}`);
  redirect(`/accounting/manual-journals/${encodeURIComponent(newId)}`);
}
