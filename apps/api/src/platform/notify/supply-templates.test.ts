// The Supply emails (P7 S00): the four vendor emails link to the vendor portal, the reorder notice links staff to the
// reorder list, dates are customer dates, and a vendor link outside /vendor/ is refused. Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/notify/supply-templates.test.ts
import { formatCustomerDate } from '@bos/locale';
import { describe, expect, it } from 'vitest';

import { EmailTemplateError, renderEmail, type EmailTemplate } from './templates';

const WORKSPACE = 'https://app.example.com';
const PORTAL = 'https://portal.example.com';
const opts = { workspaceUrl: WORKSPACE, portalUrl: PORTAL };

const PO_PATH = '/vendor/purchase-orders/0b9c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4';

const vars = {
  rfqNumber: 'RFQ-2082/83-00003',
  buyerName: 'Techrida Pvt. Ltd.',
  deadline: '2026-12-20',
  poNumber: 'PO-2082/83-00011',
  versionNo: '2',
  issuedOn: '2026-12-01',
};

const VENDOR_CASES: readonly (readonly [EmailTemplate, string, string])[] = [
  [
    'procurement.rfq_invited',
    '/vendor/rfqs/0b9c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4',
    'Request for quotation RFQ-2082/83-00003 from Techrida Pvt. Ltd.',
  ],
  ['procurement.po_issued', PO_PATH, 'Purchase order PO-2082/83-00011 from Techrida Pvt. Ltd.'],
  ['procurement.po_amended', PO_PATH, 'Purchase order PO-2082/83-00011 was changed'],
  ['procurement.po_ack_reminder', PO_PATH, 'Please acknowledge purchase order PO-2082/83-00011'],
];

describe('Supply emails (P7)', () => {
  it.each(VENDOR_CASES)('%s links to the vendor portal', (template, linkPath, subject) => {
    const email = renderEmail(template, { ...vars, linkPath }, opts);
    expect(email.text).toContain(`${PORTAL}${linkPath}`);
    expect(email.html).toContain(`${PORTAL}${linkPath}`);
    expect(`${email.text}${email.html}`).not.toContain('app.example.com');
    expect(email.subject).toBe(subject);
  });

  it('inventory.reorder links staff to the reorder list', () => {
    const email = renderEmail(
      'inventory.reorder',
      {
        itemCode: 'ITM-0042',
        itemName: 'Network switch 24 port',
        warehouseName: 'Main store',
        available: '3',
        minQuantity: '5',
        linkPath: '/inventory/reorder',
      },
      opts,
    );
    expect(email.subject).toBe('ITM-0042 is at or below its minimum stock');
    expect(email.text).toContain('https://app.example.com/inventory/reorder');
    expect(email.text).toContain('Main store');
    expect(`${email.text}${email.html}`).not.toContain('portal.example.com');
  });

  it('writes the quote deadline and the issue date as customer dates', () => {
    const rfq = renderEmail(
      'procurement.rfq_invited',
      { ...vars, linkPath: '/vendor/rfqs/0b9c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4' },
      opts,
    );
    expect(rfq.text).toContain(formatCustomerDate('2026-12-20'));
    const reminder = renderEmail(
      'procurement.po_ack_reminder',
      { ...vars, linkPath: PO_PATH },
      opts,
    );
    expect(reminder.text).toContain(formatCustomerDate('2026-12-01'));
  });

  it('refuses a vendor link outside /vendor/', () => {
    expect(() =>
      renderEmail(
        'procurement.po_issued',
        { poNumber: 'PO-1', buyerName: 'B', linkPath: '/quotations/x' },
        opts,
      ),
    ).toThrow(EmailTemplateError);
  });
});
