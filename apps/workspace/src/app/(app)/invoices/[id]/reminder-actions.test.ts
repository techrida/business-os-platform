import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { ID, KEY } from '../_lib/test-fixtures';
import { sendReminderAction } from './reminder-actions';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ sendInvoiceReminder: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({ accessToken: 't' }) }));
vi.mock('@/lib/api-receivables', () => ({ sendInvoiceReminder: mocks.sendInvoiceReminder }));
const form = (reason = '') => {
  const f = new FormData();
  f.set('invoiceId', ID);
  f.set('idempotencyKey', KEY);
  f.set('overrideReason', reason);
  return f;
};
const error = (code: string, message: string) =>
  new ApiError(409, message, { error: { code, message, correlationId: 'c' } });
beforeEach(() => {
  mocks.sendInvoiceReminder.mockReset();
  mocks.sendInvoiceReminder.mockResolvedValue({});
});
it('send reminder outcomes', async () => {
  const prev = { key: KEY };
  expect(await sendReminderAction(prev, form())).toEqual({
    key: KEY,
    done: true,
    message: 'Reminder sent.',
  });
  expect(mocks.sendInvoiceReminder).toHaveBeenLastCalledWith({ accessToken: 't' }, ID, {}, KEY);
  mocks.sendInvoiceReminder.mockRejectedValueOnce(error('invoice_on_hold', 'Hold'));
  expect(await sendReminderAction(prev, form())).toMatchObject({
    needReason: true,
    error: 'This invoice is on hold. Give a reason to send anyway.',
  });
  mocks.sendInvoiceReminder.mockRejectedValueOnce(
    error('reminders_switched_off', 'The reminders are off.'),
  );
  expect(await sendReminderAction(prev, form())).toMatchObject({ error: 'The reminders are off.' });
  await sendReminderAction(prev, form('  Customer asked for a copy  '));
  expect(mocks.sendInvoiceReminder).toHaveBeenLastCalledWith(
    { accessToken: 't' },
    ID,
    { overrideReason: 'Customer asked for a copy' },
    KEY,
  );
});
