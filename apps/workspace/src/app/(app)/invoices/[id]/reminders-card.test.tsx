import { InvoiceReminderDtoSchema, type InvoiceReminderDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ID } from '../_lib/test-fixtures';
import { RemindersCard, stepLabel } from './reminders-card';
vi.mock('./send-reminder-dialog', () => ({
  SendReminderDialog: () => <button>Send reminder now</button>,
}));
function render(reminders: InvoiceReminderDto[], canSend: boolean) {
  return renderToStaticMarkup(
    <RemindersCard
      invoiceId={ID}
      reminders={reminders}
      canSend={canSend}
      reloadHref={`/invoices/${ID}`}
    />,
  );
}
const row = InvoiceReminderDtoSchema.parse({
  id: '99999999-9999-4999-8999-999999999999',
  stepKey: 'after_7',
  dueOn: '2026-12-08',
  state: 'sent',
  skipReason: null,
  recipients: [{ name: 'Riya Billing', emailMasked: 'r***@acme.test' }],
  sentByName: null,
  overrideReason: null,
  createdAt: '2026-12-08T06:00:00.000Z',
});
it('shows the log with labels', () => {
  const html = render(
    [
      row,
      {
        ...row,
        id: '88888888-8888-4888-8888-888888888888',
        stepKey: 'after_1',
        state: 'skipped',
        skipReason: 'superseded',
        recipients: [],
      },
    ],
    true,
  );
  for (const text of [
    '7 days after due',
    'Sent',
    'r***@acme.test',
    '1 day after due',
    'Skipped',
    'A later step was due',
    'Send reminder now',
  ])
    expect(html).toContain(text);
});

it('empty log, no send button without permission', () => {
  const html = render([], false);
  expect(html).toContain('No reminders yet.');
  expect(html).not.toContain('Send reminder now');
  expect(stepLabel('manual')).toBe('By hand');
  expect(stepLabel('on_due')).toBe('On the due date');
  expect(stepLabel('before_1')).toBe('1 day before due');
});
