import type { StatementDto } from '@bos/contracts';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) =>
    createElement('a', { href }, children),
}));

import { StatementTable } from './statement-table';

const STATEMENT: StatementDto = {
  kind: 'profit_and_loss',
  layoutId: '22222222-2222-4222-8222-222222222222',
  isExample: true,
  reviewed: false,
  from: '2025-07-17',
  to: '2025-08-16',
  compareFrom: '2025-06-17',
  compareTo: '2025-07-16',
  drillFrom: '2025-07-17',
  booksState: 'trial',
  unpostedEvents: 0,
  unmappedCodes: [],
  lines: [
    {
      lineNo: 1,
      label: 'Income',
      depth: 0,
      kind: 'accounts',
      amountNpr: '500.00',
      compareNpr: '400.00',
      accountIds: ['33333333-3333-4333-8333-333333333333'],
      accounts: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          code: '4000',
          name: 'Sales',
          amountNpr: '500.00',
          compareNpr: '400.00',
        },
      ],
    },
    {
      lineNo: 2,
      label: 'Net profit',
      depth: 0,
      kind: 'formula',
      amountNpr: '500.00',
      compareNpr: '400.00',
      accountIds: [],
      accounts: [],
    },
  ],
};

describe('StatementTable', () => {
  it('indents lines, bolds totals, lists accounts with ledger links, and shows comparison', () => {
    const html = renderToStaticMarkup(createElement(StatementTable, { statement: STATEMENT }));
    expect(html).toContain('<th scope="col">Comparison</th>');
    expect(html).toContain('font-weight:bold');
    expect(html).toContain('Accounts');
    expect(html).toContain(
      'href="/accounting/accounts/33333333-3333-4333-8333-333333333333?from=2025-07-17&amp;to=2025-08-16"',
    );
    expect(html).toContain('400.00');
  });

  it('omits the Comparison column when there is no comparison', () => {
    const withoutComparison: StatementDto = {
      ...STATEMENT,
      compareFrom: null,
      compareTo: null,
      lines: STATEMENT.lines.map((line) => ({ ...line, compareNpr: null })),
    };
    const html = renderToStaticMarkup(
      createElement(StatementTable, { statement: withoutComparison }),
    );
    expect(html).not.toContain('Comparison');
    expect(html).toContain('Net profit');
  });
});
