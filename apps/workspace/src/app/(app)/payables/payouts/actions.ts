'use server';

import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { keyOf } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import { closeShortPaymentRequest } from '@/lib/api-payables';
import {
  confirmPayout,
  recordPayout,
  rejectPayout,
  reversePayout,
  withdrawPayout,
} from '@/lib/api-payouts';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import type { Session } from '@/lib/session';

import { parseReason } from '../../procurement/orders/_lib/forms';
import { payoutFailure } from './_lib/failure';
import { readRecordPaymentForm } from './_lib/model';
import type { ActionState } from './_lib/state';

const PAYOUTS = '/payables/payouts';
const REQUESTS = '/payables/payment-requests';
const outOfDate = 'This form is out of date.';
const noPermission = 'Your roles do not include this action.';

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

const refused = (key: string, err: unknown): ActionState => {
  const failure = payoutFailure(err);
  return {
    key: failure.definite ? randomUUID() : key,
    error: failure.message,
    ...(failure.reload ? { reload: true } : {}),
  };
};

/** The session, or null when the live grants do not hold `permission` (no API call is made then). */
async function allowed(path: string, permission: Permission): Promise<Session | null> {
  const session = await requireStaffSession(path);
  return hasGrant(await getGrants(session), permission) ? session : null;
}

function revalidate(payoutId: string | null, requestId: string): void {
  revalidatePath(PAYOUTS);
  if (payoutId !== null) revalidatePath(`${PAYOUTS}/${payoutId}`);
  if (isGuid(requestId)) revalidatePath(`${REQUESTS}/${requestId}`);
}

export async function recordPaymentAction(prev: ActionState, form: FormData): Promise<ActionState> {
  const requestId = text(form, 'requestId');
  if (!isGuid(requestId)) return { key: prev.key, error: outOfDate, reload: true };
  const key = keyOf(form);
  const session = await allowed(`${REQUESTS}/${requestId}`, 'payables.payout.record');
  if (session === null) return { key, error: noPermission };
  const read = readRecordPaymentForm(form, requestId);
  if (!read.ok) return { key, errors: read.errors };
  let payoutId: string;
  try {
    payoutId = (await recordPayout(session, read.body, key)).id;
  } catch (err) {
    return refused(key, err);
  }
  revalidate(payoutId, requestId);
  return {
    key: randomUUID(),
    done: 'The payment was recorded. A second person must confirm it before the bill is marked paid.',
  };
}

type Command = 'confirm' | 'reject' | 'withdraw' | 'reverse';

const COMMANDS: Record<Command, { permission: Permission; done: string }> = {
  confirm: {
    permission: 'payables.payout.confirm',
    done: 'The payment was confirmed and numbered.',
  },
  reject: { permission: 'payables.payout.confirm', done: 'The payment was rejected.' },
  withdraw: { permission: 'payables.payout.record', done: 'The payment was withdrawn.' },
  reverse: {
    permission: 'payables.payout.confirm',
    done: 'The payment was reversed. The bills are unpaid again.',
  },
};

async function command(prev: ActionState, form: FormData, op: Command): Promise<ActionState> {
  const payoutId = text(form, 'payoutId');
  if (!isGuid(payoutId)) return { key: prev.key, error: outOfDate, reload: true };
  const key = keyOf(form);
  const session = await allowed(`${PAYOUTS}/${payoutId}`, COMMANDS[op].permission);
  if (session === null) return { key, error: noPermission };
  const expectedVersion = Number(form.get('expectedVersion'));
  const reason = parseReason(text(form, 'reason'));
  if ((op === 'reject' || op === 'reverse') && !reason.ok) {
    return { key, errors: { reason: reason.error } };
  }
  try {
    if (op === 'confirm') {
      const soleEligibleReason = text(form, 'soleEligibleReason');
      await confirmPayout(
        session,
        payoutId,
        { expectedVersion, ...(soleEligibleReason === '' ? {} : { soleEligibleReason }) },
        key,
      );
    } else if (op === 'withdraw') {
      await withdrawPayout(session, payoutId, { expectedVersion }, key);
    } else if (reason.ok) {
      const call = op === 'reject' ? rejectPayout : reversePayout;
      await call(session, payoutId, { expectedVersion, reason: reason.data }, key);
    }
  } catch (err) {
    return refused(key, err);
  }
  revalidate(payoutId, text(form, 'requestId'));
  return { key: randomUUID(), done: COMMANDS[op].done };
}

export async function confirmPayoutAction(prev: ActionState, form: FormData) {
  return command(prev, form, 'confirm');
}
export async function rejectPayoutAction(prev: ActionState, form: FormData) {
  return command(prev, form, 'reject');
}
export async function withdrawPayoutAction(prev: ActionState, form: FormData) {
  return command(prev, form, 'withdraw');
}
export async function reversePayoutAction(prev: ActionState, form: FormData) {
  return command(prev, form, 'reverse');
}

export async function closeShortAction(prev: ActionState, form: FormData): Promise<ActionState> {
  const requestId = text(form, 'requestId');
  if (!isGuid(requestId)) return { key: prev.key, error: outOfDate, reload: true };
  const key = keyOf(form);
  const session = await allowed(`${REQUESTS}/${requestId}`, 'payables.payout.confirm');
  if (session === null) return { key, error: noPermission };
  const reason = parseReason(text(form, 'reason'));
  if (!reason.ok) return { key, errors: { reason: reason.error } };
  const expectedVersion = Number(form.get('expectedVersion'));
  try {
    await closeShortPaymentRequest(
      session,
      requestId,
      { expectedVersion, reason: reason.data },
      key,
    );
  } catch (err) {
    return refused(key, err);
  }
  revalidate(null, requestId);
  revalidatePath(REQUESTS);
  return { key: randomUUID(), done: 'The request was closed short.' };
}
