'use server';

import { randomUUID } from 'node:crypto';

import type { InvoiceHoldKind } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { describeBillingFailure, keyAfterFailure } from '@/lib/api-billing';
import { requireStaffSession } from '@/lib/bff';

import { openInvoiceHold, resolveInvoiceHold } from './holds-api';

/**
 * Open and resolve an invoice hold from the invoice detail (unit C24). Each form carries an Idempotency-Key the page
 * generated once per render; it is kept after a refused field and an unknown outcome, so a double click or a retry
 * after a timeout opens or resolves once, and rotated only after a final answer (`keyAfterFailure`).
 *
 * This file exports only async functions and types: a Server Actions file cannot export values.
 */

export interface HoldActionState {
  /** The key the next submit will use. */
  key: string;
  error?: string;
  /** The page is out of date: offer a reload. */
  reload?: boolean;
  /** One sentence per wrong field; the request never reached the API (except the disputed amount, which it judges). */
  errors?: { kind?: string; reason?: string; amountDisputed?: string; resolution?: string };
  done?: boolean;
  message?: string;
}

type Refusal = Pick<HoldActionState, 'error' | 'reload' | 'errors'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9-]{8,64}$/;
const TEXT_MAX = 1000;
const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;
const INCOMPLETE = 'This form is incomplete. Reload the page.';

const isKind = (value: string): value is InvoiceHoldKind =>
  value === 'dispute' || value === 'on_hold';

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

/** The status and error code of an API refusal; null for anything else. */
function codeOf(err: unknown): { status: number; code: unknown } | null {
  if (!(err instanceof ApiError)) return null;
  const { code } = (err.body as { error?: { code?: unknown } } | undefined)?.error ?? {};
  return { status: err.status, code };
}

/** The refusals of opening a hold the generic wording would get wrong. */
function openRefusal(err: unknown): Refusal | null {
  const r = codeOf(err);
  if (r === null) return null;
  if (r.status === 400 && r.code === 'disputed_amount_too_high') {
    return { errors: { amountDisputed: 'The disputed amount is more than the invoice owes.' } };
  }
  if (r.status === 403) return { error: 'Your roles do not let you put this invoice on hold.' };
  if (r.status === 409 && r.code === 'invoice_hold_open') {
    return { error: 'This invoice already has an open hold. Reload to see it.', reload: true };
  }
  if (r.status === 409 && r.code === 'invoice_not_open') {
    return {
      error: 'Nothing is owed on this invoice any more, so it cannot be put on hold.',
      reload: true,
    };
  }
  return null;
}

/** The refusals of resolving a hold the generic wording would get wrong. */
function resolveRefusal(err: unknown): Refusal | null {
  const r = codeOf(err);
  if (r === null) return null;
  if (r.status === 403) return { error: 'Your roles do not let you resolve this hold.' };
  if (r.status === 409 && r.code === 'invoice_hold_resolved') {
    return { error: 'This hold is already resolved. Reload to see it.', reload: true };
  }
  if (r.status === 409 && r.code === 'conflict') {
    return { error: 'Someone changed this hold. Reload to see it.', reload: true };
  }
  return null;
}

/** The state after a failed call: the refusal in the hold's own words, else the billing wording. */
function failed(err: unknown, sendKey: string, refusal: Refusal | null): HoldActionState {
  const next = keyAfterFailure(err, sendKey);
  if (refusal !== null) return { key: next, ...refusal };
  const failure = describeBillingFailure(err);
  return { key: next, error: failure.message, ...(failure.reload ? { reload: true } : {}) };
}

/** `POST /v1/receivables/invoices/:id/holds`. */
export async function openHoldAction(
  prev: HoldActionState,
  form: FormData,
): Promise<HoldActionState> {
  const submitted = text(form, 'idempotencyKey');
  const key = KEY.test(submitted) ? submitted : prev.key;
  const id = text(form, 'invoiceId');
  if (!UUID.test(id)) return { key, error: INCOMPLETE, reload: true };

  const kind = text(form, 'kind');
  const reason = text(form, 'reason').trim();
  const amount = text(form, 'amountDisputed').trim();
  const errors: NonNullable<HoldActionState['errors']> = {};
  if (!isKind(kind)) errors.kind = 'Choose Dispute or On hold.';
  if (reason === '') errors.reason = 'Say why this invoice is on hold.';
  else if (reason.length > TEXT_MAX) errors.reason = 'Keep the reason under 1000 characters.';
  if (amount !== '' && (!AMOUNT.test(amount) || !/[1-9]/.test(amount))) {
    errors.amountDisputed = 'Enter an amount above zero, with at most two decimals.';
  }
  // `!isKind` repeats the kind error for the compiler: past this line `kind` is a hold kind.
  if (Object.keys(errors).length > 0 || !isKind(kind)) return { key, errors };

  const session = await requireStaffSession(`/invoices/${id}`);
  const sendKey = KEY.test(submitted) ? submitted : randomUUID();
  try {
    await openInvoiceHold(
      session,
      id,
      amount === '' ? { kind, reason } : { kind, reason, amountDisputed: amount },
      sendKey,
    );
    return { key: sendKey, done: true, message: 'Invoice put on hold.' };
  } catch (err) {
    return failed(err, sendKey, openRefusal(err));
  }
}

/** `POST /v1/receivables/invoice-holds/:id/resolve`. */
export async function resolveHoldAction(
  prev: HoldActionState,
  form: FormData,
): Promise<HoldActionState> {
  const submitted = text(form, 'idempotencyKey');
  const key = KEY.test(submitted) ? submitted : prev.key;
  const holdId = text(form, 'holdId');
  const invoiceId = text(form, 'invoiceId');
  const expectedVersion = Number(text(form, 'expectedVersion'));
  if (
    !UUID.test(holdId) ||
    !UUID.test(invoiceId) ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return { key, error: INCOMPLETE, reload: true };
  }

  const resolution = text(form, 'resolution').trim();
  if (resolution === '') return { key, errors: { resolution: 'Say how the hold was resolved.' } };
  if (resolution.length > TEXT_MAX) {
    return { key, errors: { resolution: 'Keep the resolution under 1000 characters.' } };
  }

  const session = await requireStaffSession(`/invoices/${invoiceId}`);
  const sendKey = KEY.test(submitted) ? submitted : randomUUID();
  try {
    await resolveInvoiceHold(session, holdId, { resolution, expectedVersion }, sendKey);
    return { key: sendKey, done: true, message: 'Hold resolved.' };
  } catch (err) {
    return failed(err, sendKey, resolveRefusal(err));
  }
}
