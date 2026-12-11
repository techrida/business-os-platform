import { formatMoney } from '@bos/locale';
import { describe, expect, it } from 'vitest';

import type { StatementData } from './statement-build';
import { renderStatementHtml } from './statement-html';

const data = (over: Partial<StatementData> = {}): StatementData => ({
  companyName: 'Techrida Pvt. Ltd.',
  customerName: 'Himalayan Traders Pvt. Ltd.',
  from: '2026-11-01',
  to: '2026-11-30',
  generatedOn: '2026-12-05',
  sections: [
    {
      currency: 'NPR',
      opening: '1000.00',
      lines: [
        {
          date: '2026-11-05',
          kind: 'payment_reversed',
          number: 'RCPT-1',
          dueDate: null,
          debit: '200.00',
          credit: null,
          balance: '620.00',
        },
      ],
      totalDebit: '200.00',
      totalCredit: '0.00',
      closing: '620.00',
    },
    {
      currency: 'USD',
      opening: '0.00',
      lines: [],
      totalDebit: '0.00',
      totalCredit: '0.00',
      closing: '0.00',
    },
  ],
  ...over,
});

describe('renderStatementHtml', () => {
  it('draws a table per currency with opening and closing rows', () => {
    const html = renderStatementHtml(data());
    expect(html).toContain('Statement of account');
    expect(html).toContain('<h2>NPR</h2>');
    expect(html).toContain('<h2>USD</h2>');
    expect(html).toContain('Opening balance');
    expect(html).toContain('Closing balance');
    expect(html).toContain('Payment reversed');
    expect(html).toContain(formatMoney('620.00', 'NPR'));
  });

  it('escapes every text and allows no network', () => {
    const html = renderStatementHtml(data({ customerName: '<script>x</script>' }));
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>x');
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
  });

  it('says there is nothing when no section exists', () => {
    expect(renderStatementHtml(data({ sections: [] }))).toContain(
      'No transactions in this period.',
    );
  });
});
