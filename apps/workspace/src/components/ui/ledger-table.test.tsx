import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) =>
    createElement('a', { href }, children),
}));

import { LedgerTable } from './ledger-table';

describe('LedgerTable', () => {
  it('shows opening, a linked journal, running balance, and closing', () => {
    const html = renderToStaticMarkup(
      createElement(LedgerTable, {
        ledger: {
          account: { id: 'account', code: '100', name: 'Cash' },
          openingNpr: '100.00',
          closingNpr: '80.00',
          lines: [
            {
              journalId: 'journal',
              journalNumber: 'JV-2082/83-00001',
              accountingDate: '2026-08-05',
              sourceType: 'vendor_bill',
              sourceNumber: 'B-1',
              memo: 'Supplies',
              debitNpr: '0.00',
              creditNpr: '20.00',
              balanceNpr: '80.00',
              partyName: null,
            },
          ],
        },
      }),
    );
    expect(html).toContain('Opening balance');
    expect(html).toContain('href="/accounting/journals/journal"');
    expect(html).toContain('80.00');
    expect(html).toContain('Closing balance');
  });
});
