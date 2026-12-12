import { formatMoney } from '@bos/locale';
import { describe, expect, it } from 'vitest';
import { type StatementData } from './statement-build';
import { renderStatementHtml } from './statement-html';
const data: StatementData = {
  companyName: 'Company & Co',
  customerName: 'Customer',
  from: '2026-11-01',
  to: '2026-11-30',
  generatedOn: '2026-12-05',
  sections: [
    {
      currency: 'NPR',
      opening: '420.00',
      lines: [
        {
          date: '2026-11-03',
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
      opening: '10.00',
      closing: '10.00',
      lines: [],
      totalDebit: '0.00',
      totalCredit: '0.00',
    },
  ],
};
describe('statement HTML', () => {
  it('draws a table per currency with opening and closing rows', () => {
    const html = renderStatementHtml(data);
    for (const text of [
      'Statement of account',
      '<h2>NPR</h2>',
      '<h2>USD</h2>',
      'Opening balance',
      'Closing balance',
      'Payment reversed',
      formatMoney('620.00', 'NPR'),
    ])
      expect(html).toContain(text);
    expect(html.match(/<table class="items">/g)).toHaveLength(2);
  });
  it('escapes every text and allows no network', () => {
    const html = renderStatementHtml({ ...data, customerName: '<script>x</script>' });
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>x');
    expect(html).toContain("content=\"default-src 'none'; style-src 'unsafe-inline'\"");
    expect(html).toContain('Company &amp; Co');
  });
  it('says there is nothing when no section exists', () => {
    expect(renderStatementHtml({ ...data, sections: [] })).toContain(
      'No transactions in this period.',
    );
  });
});
