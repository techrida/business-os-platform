'use server';

import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import { putSetting } from '@/lib/api-admin';
import {
  cancelPayoutBatch,
  confirmPayoutBatch,
  createPayoutBatch,
  exportPayoutBatch,
} from '@/lib/api-payout-batches';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import type { Session } from '@/lib/session';

import { batchFailure } from './_lib/failure';
import { readConfirmBatchForm, readCreateBatchForm } from './_lib/model';
import type { ActionState } from './_lib/state';

const BATCHES = '/payables/batches';
const PAYOUTS = '/payables/payouts';
const SETTING = 'payables.bank_file_format_confirmed';
const noPermission = 'Your roles do not include this action.';
const outOfDate = 'This form is out of date.';

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

const refused = (key: string, err: unknown): ActionState => {
  const failure = batchFailure(err);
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

function revalidate(batchId?: string): void {
  revalidatePath(BATCHES);
  revalidatePath(PAYOUTS);
  if (batchId !== undefined) revalidatePath(`${BATCHES}/${batchId}`);
}

export async function createPayoutBatchAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = keyOf(form);
  const session = await allowed(BATCHES, ['payables.payout.record']);
  if (session === null) return { key, error: noPermission };
  const read = readCreateBatchForm(form);
  if (!read.ok) return { key, errors: read.errors };

  let batchId: string;
  try {
    batchId = (await createPayoutBatch(session, read.body, key)).id;
  } catch (err) {
    return refused(key, err);
  }
  revalidate();
  redirect(`${BATCHES}/${batchId}`);
}

type Command = 'export' | 'confirm' | 'cancel';

const COMMANDS: Record<Command, { permission: Permission; done: string }> = {
  export: { permission: 'payables.payout.record', done: 'The bank file is ready to download.' },
  confirm: { permission: 'payables.payout.confirm', done: 'The batch was confirmed.' },
  cancel: { permission: 'payables.payout.record', done: 'The batch was cancelled.' },
};

async function command(prev: ActionState, form: FormData, op: Command): Promise<ActionState> {
  const batchId = text(form, 'batchId');
  if (!isGuid(batchId)) return { key: prev.key, error: outOfDate, reload: true };
  const key = keyOf(form);
  const session = await allowed(`${BATCHES}/${batchId}`, [COMMANDS[op].permission]);
  if (session === null) return { key, error: noPermission };
  const expectedVersion = Number(text(form, 'expectedVersion'));
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return { key, error: outOfDate, reload: true };
  }

  try {
    if (op === 'export') {
      await exportPayoutBatch(session, batchId, { expectedVersion }, key);
    } else if (op === 'cancel') {
      await cancelPayoutBatch(session, batchId, { expectedVersion }, key);
    } else {
      const payoutIds = form
        .getAll('payoutId')
        .filter((value): value is string => typeof value === 'string' && value !== '');
      const read = readConfirmBatchForm(form, payoutIds);
      if (!read.ok) return { key, errors: read.errors };
      await confirmPayoutBatch(session, batchId, read.body, key);
    }
  } catch (err) {
    return refused(key, err);
  }
  revalidate(batchId);
  return { key: randomUUID(), done: COMMANDS[op].done };
}

export async function exportPayoutBatchAction(prev: ActionState, form: FormData) {
  return command(prev, form, 'export');
}

export async function confirmPayoutBatchAction(prev: ActionState, form: FormData) {
  return command(prev, form, 'confirm');
}

export async function cancelPayoutBatchAction(prev: ActionState, form: FormData) {
  return command(prev, form, 'cancel');
}

export async function setBankFileFormatAction(
  prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = prev.key;
  const session = await allowed(BATCHES, ['settings.finance.write', 'admin.settings.write']);
  if (session === null) return { key, error: noPermission };
  const value = text(form, 'value');
  if (value !== 'true' && value !== 'false') return { key, error: outOfDate, reload: true };
  const version = text(form, 'expectedVersion');
  const expectedVersion = version === '' ? null : Number(version);
  if (
    expectedVersion !== null &&
    (!Number.isInteger(expectedVersion) || expectedVersion < 1)
  ) {
    return { key, error: outOfDate, reload: true };
  }
  try {
    await putSetting(session, SETTING, value === 'true', expectedVersion);
  } catch (err) {
    return refused(key, err);
  }
  revalidate();
  return { key: randomUUID(), done: 'The bank file format setting was saved.' };
}
