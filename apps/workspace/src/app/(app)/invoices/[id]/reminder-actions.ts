'use server';

import { randomUUID } from 'node:crypto';
import { ApiError } from '@/lib/api';
import { describeBillingFailure, keyAfterFailure } from '@/lib/api-billing';
import { sendInvoiceReminder } from '@/lib/api-receivables';
import { requireStaffSession } from '@/lib/bff';

export interface ReminderActionState {
  key: string;
  error?: string;
  reload?: boolean;
  needReason?: boolean;
  done?: boolean;
  message?: string;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9-]{8,64}$/;
function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}
const REMINDER_CONFLICTS = new Set([
  'reminders_switched_off',
  'customer_opted_out',
  'no_reminder_recipient',
  'invoice_not_open',
]);

export async function sendReminderAction(
  prev: ReminderActionState,
  form: FormData,
): Promise<ReminderActionState> {
  const submitted = text(form, 'idempotencyKey');
  const key = KEY.test(submitted) ? submitted : prev.key;
  const id = text(form, 'invoiceId');
  if (!UUID.test(id))
    return { key, error: 'This form is incomplete. Reload the page.', reload: true };
  const reason = text(form, 'overrideReason').trim();
  if (reason.length > 1000)
    return { key, needReason: true, error: 'Keep the reason under 1000 characters.' };
  const session = await requireStaffSession(`/invoices/${id}`);
  const sendKey = KEY.test(submitted) ? submitted : randomUUID();
  try {
    await sendInvoiceReminder(
      session,
      id,
      reason === '' ? {} : { overrideReason: reason },
      sendKey,
    );
    return { key: sendKey, done: true, message: 'Reminder sent.' };
  } catch (err) {
    const next = keyAfterFailure(err, sendKey);
    if (err instanceof ApiError) {
      const { code, message } =
        (err.body as { error?: { code?: unknown; message?: unknown } } | undefined)?.error ?? {};
      if (err.status === 409 && code === 'invoice_on_hold')
        return {
          key: next,
          needReason: true,
          error: 'This invoice is on hold. Give a reason to send anyway.',
        };
      if (
        err.status === 409 &&
        typeof code === 'string' &&
        REMINDER_CONFLICTS.has(code) &&
        typeof message === 'string'
      )
        return { key: next, error: message };
      if (err.status === 403)
        return { key: next, error: 'Your roles do not let you send reminders on this invoice.' };
    }
    const failure = describeBillingFailure(err);
    return {
      key: next,
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
      ...(reason !== '' ? { needReason: true } : {}),
    };
  }
}
