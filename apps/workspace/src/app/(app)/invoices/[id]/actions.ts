'use server';

import { salesLineErrors } from '@/lib/sales-line-errors';
import { randomUUID } from 'node:crypto';

import type { EditInvoiceDueDateBody } from '@bos/contracts';
import { formatCustomerDate } from '@bos/locale';

import { NO_APPROVER_MESSAGE } from '@/components/p2/quote-builder/failure';
import { ApiError, apiFetch } from '@/lib/api';
import {
  describeBillingFailure,
  discardInvoice,
  issueInvoice,
  issueOutcomeMessage,
  keyAfterFailure,
  reopenInvoice,
  submitInvoice,
} from '@/lib/api-billing';
import { requireStaffSession } from '@/lib/bff';
import type { Session } from '@/lib/session';

import { NOTE_CREATOR_CANNOT_ISSUE } from '../_lib/gates';

/**
 * Submit, issue and discard one invoice. Serves the NFR "no double issue, no double decision": each
 * form carries an Idempotency-Key that the page generated once per render, and `expectedVersion`,
 * the `version` of the invoice row the person actually looked at, so a stale click is refused with
 * 409 instead of acting on a document that has moved.
 *
 * The key is kept after an unknown outcome (timeout, 5xx) and after the in-progress 409, and rotated
 * only after a final answer, by the billing client's `keyAfterFailure`. Issuing an invoice that is
 * already issued is a success (`already_issued`), never an error. Nothing here computes an amount, a
 * number or a date: the server sets all three.
 *
 * Every action returns `done` with a toast message; closing its dialog reloads the page.
 * This file exports only async functions and types: a Server Actions file cannot export values.
 */

export interface InvoiceActionState {
  /** The key the next submit will use. */
  key: string;
  error?: string;
  /** The page is out of date: offer a reload. */
  reload?: boolean;
  /** One sentence per wrong field; the request never reached the API. */
  errors?: { reason?: string; dueDate?: string };
  /** The API accepted the request. */
  done?: boolean;
  /** What to tell the person once `done`. */
  message?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The page's key is a UUID; anything else in the hidden field was tampered with or lost. */
const KEY = /^[A-Za-z0-9-]{8,64}$/;
const REASON_MAX = 1000;

const BROKEN: Pick<InvoiceActionState, 'error' | 'reload'> = {
  error: 'This form is incomplete. Reload the page.',
  reload: true,
};

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

interface Ctx {
  session: Session;
  id: string;
  expectedVersion: number;
}

/**
 * What every action does first: check the id and the version, take the page's key, then call the API.
 * Validation never reaches the API, so the same key is still unused afterwards.
 */
async function run(
  prev: InvoiceActionState,
  form: FormData,
  send: (ctx: Ctx, key: string) => Promise<string>,
  words?: (err: unknown) => string | undefined,
): Promise<InvoiceActionState> {
  const id = text(form, 'invoiceId');
  const versionText = text(form, 'expectedVersion');
  const expectedVersion = /^\d{1,9}$/.test(versionText) ? Number(versionText) : 0;
  if (!UUID.test(id) || expectedVersion < 1) return { key: prev.key, ...BROKEN };

  const session = await requireStaffSession(`/invoices/${id}`);
  const submitted = text(form, 'idempotencyKey');
  const key = KEY.test(submitted) ? submitted : randomUUID();

  try {
    const message = await send({ session, id, expectedVersion }, key);
    return { key, done: true, message };
  } catch (err) {
    const failure = describeBillingFailure(err);
    return {
      key: keyAfterFailure(err, key),
      error: words?.(err) ?? failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
}

function classificationMessage(err: unknown) {
  return (
    Object.entries(salesLineErrors(err))
      .map(([field, message]) => {
        const index = /^lines\.(\d+)\./.exec(field)?.[1];
        return index === undefined ? message : `Line ${Number(index) + 1}: ${message}`;
      })
      .join(' ') || undefined
  );
}

/** `POST /v1/invoices/:id/submit`: send a draft or returned invoice to the approvers. */
export async function submitInvoiceAction(
  prev: InvoiceActionState,
  form: FormData,
): Promise<InvoiceActionState> {
  return run(
    prev,
    form,
    async (c, key) => {
      await submitInvoice(c.session, c.id, { expectedVersion: c.expectedVersion }, key);
      return 'Submitted for approval.';
    },
    (err) =>
      err instanceof ApiError &&
      err.status === 422 &&
      (err.body as { error?: { code?: string } })?.error?.code === 'NO_ELIGIBLE_APPROVER'
        ? NO_APPROVER_MESSAGE
        : classificationMessage(err),
  );
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The issue refusals the billing client would word generically, in the invoice's own terms. */
function issueRefusal(err: unknown): string | undefined {
  if (!(err instanceof ApiError)) return undefined;
  const error = (
    err.body as {
      error?: { code?: unknown; reason?: unknown; details?: Record<string, unknown> };
    }
  )?.error;
  // TR-Q12f: the creator of a credit or debit note may not issue it.
  if (err.status === 403 && error?.reason === 'separation_of_duties') {
    return NOTE_CREATOR_CANNOT_ISSUE;
  }
  if (err.status !== 422 || error?.code !== 'DUE_DATE_BEFORE_ISSUE') return undefined;
  // Only a plain date is echoed from `details`.
  const due = error.details?.['dueDate'];
  const when = typeof due === 'string' && ISO_DAY.test(due) ? ` (${formatCustomerDate(due)})` : '';
  return `The due date${when} is before today, so this invoice cannot be issued. An invoice is issued with a due date of today or later.`;
}

/** `POST /v1/invoices/:id/issue`: both `issued` and `already_issued` are a success. */
export async function issueInvoiceAction(
  prev: InvoiceActionState,
  form: FormData,
): Promise<InvoiceActionState> {
  return run(
    prev,
    form,
    async (c, key) =>
      issueOutcomeMessage(
        await issueInvoice(c.session, c.id, { expectedVersion: c.expectedVersion }, key),
      ),
    (err) => classificationMessage(err) ?? issueRefusal(err),
  );
}

/** `POST /v1/invoices/:id/discard`: the reason is required, and an empty one never reaches the API. */
export async function discardInvoiceAction(
  prev: InvoiceActionState,
  form: FormData,
): Promise<InvoiceActionState> {
  const reason = text(form, 'reason').trim();
  if (reason === '' || reason.length > REASON_MAX) {
    const submitted = text(form, 'idempotencyKey');
    return {
      key: KEY.test(submitted) ? submitted : prev.key,
      errors: {
        reason:
          reason === ''
            ? 'Say why this invoice is being discarded.'
            : `Keep the reason under ${REASON_MAX} characters.`,
      },
    };
  }
  return run(prev, form, async (c, key) => {
    await discardInvoice(c.session, c.id, { expectedVersion: c.expectedVersion, reason }, key);
    return 'Discarded.';
  });
}

/**
 * `PATCH /v1/invoices/:id/due-date` with the page's Idempotency-Key. The billing client posts only, so the call is
 * here; a refusal throws the same `ApiError` its commands throw, so `describeBillingFailure` and `keyAfterFailure`
 * treat it like every other action. A success answers the InvoiceDetail, which the reload replaces anyway.
 */
async function patchInvoiceDueDate(
  session: Session,
  id: string,
  body: EditInvoiceDueDateBody,
  key: string,
): Promise<void> {
  const path = `/v1/invoices/${encodeURIComponent(id)}/due-date`;
  const res = await apiFetch(session, path, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(body),
  });
  if (res.ok) return;
  const text = await res.text();
  let parsed: unknown = text === '' ? undefined : text;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    // Not JSON: keep the text as the body.
  }
  throw new ApiError(res.status, `PATCH ${path} failed with ${res.status}`, parsed);
}

const DUE_DATE_PAST =
  'Pick today or a later date. An invoice cannot be issued with a due date before today.';

/** A due date before today (422 DUE_DATE_BEFORE_ISSUE, the rule issue applies), in the dialog's own terms. */
function dueDateRefusal(err: unknown): string | undefined {
  if (!(err instanceof ApiError) || err.status !== 422) return undefined;
  const code = (err.body as { error?: { code?: unknown } } | undefined)?.error?.code;
  return code === 'DUE_DATE_BEFORE_ISSUE' ? DUE_DATE_PAST : undefined;
}

/** `PATCH /v1/invoices/:id/due-date`: a new due date on a draft or returned invoice. */
export async function editInvoiceDueDateAction(
  prev: InvoiceActionState,
  form: FormData,
): Promise<InvoiceActionState> {
  const dueDate = text(form, 'dueDate').trim();
  const submitted = text(form, 'idempotencyKey');
  if (!ISO_DAY.test(dueDate)) {
    return {
      key: KEY.test(submitted) ? submitted : prev.key,
      errors: { dueDate: 'Pick the new due date.' },
    };
  }
  const state = await run(
    prev,
    form,
    async (c, key) => {
      await patchInvoiceDueDate(
        c.session,
        c.id,
        { expectedVersion: c.expectedVersion, dueDate },
        key,
      );
      return `Due date changed to ${formatCustomerDate(dueDate)}.`;
    },
    dueDateRefusal,
  );
  // A date the API refused goes on the field, where the person picks another one.
  return state.error === DUE_DATE_PAST
    ? { key: state.key, errors: { dueDate: DUE_DATE_PAST } }
    : state;
}

/** `POST /v1/invoices/:id/reopen`: an approved invoice back to draft; the reason is required. */
export async function reopenInvoiceAction(
  prev: InvoiceActionState,
  form: FormData,
): Promise<InvoiceActionState> {
  const reason = text(form, 'reason').trim();
  if (reason === '' || reason.length > REASON_MAX) {
    const submitted = text(form, 'idempotencyKey');
    return {
      key: KEY.test(submitted) ? submitted : prev.key,
      errors: {
        reason:
          reason === ''
            ? 'Say why this invoice goes back to draft.'
            : `Keep the reason under ${REASON_MAX} characters.`,
      },
    };
  }
  return run(prev, form, async (c, key) => {
    await reopenInvoice(c.session, c.id, { expectedVersion: c.expectedVersion, reason }, key);
    return 'Back in draft.';
  });
}
