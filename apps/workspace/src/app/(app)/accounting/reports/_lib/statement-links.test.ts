import type { FiscalYearDto, StatementDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { resolvePeriod, statementCsv, STATEMENT_LINKS } from './statement-links';

const YEARS: FiscalYearDto[] = [
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    label: '2082/83',
    startDate: '2025-07-17',
    endDate: '2026-07-16',
    status: 'open',
    closedAt: null,
    closedBy: null,
    closingJournalId: null,
    createdBy: null,
    version: 1,
    createdAt: '2025-07-16T00:00:00Z',
    updatedAt: '2025-07-16T00:00:00Z',
    periods: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        fiscalYearId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        periodNo: 1,
        bsYear: 2082,
        bsMonth: 4,
        name: 'Shrawan 2082',
        startDate: '2025-07-17',
        endDate: '2025-08-16',
        status: 'open',
        softClosedAt: null,
        softClosedBy: null,
        hardClosedAt: null,
        hardClosedBy: null,
        reopenRequestId: null,
        lastReopenReason: null,
        version: 1,
        createdAt: '2025-07-16T00:00:00Z',
        updatedAt: '2025-07-16T00:00:00Z',
        notPosted: 0,
      },
    ],
  },
];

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
      accountIds: [],
      accounts: [],
    },
    {
      lineNo: 2,
      label: 'Net profit',
      depth: 1,
      kind: 'formula',
      amountNpr: '500.00',
      compareNpr: '400.00',
      accountIds: [],
      accounts: [],
    },
  ],
};

describe('statement links and CSV', () => {
  it('includes the cash-flow and project-profitability hub links with definitions', () => {
    expect(STATEMENT_LINKS).toContainEqual({
      href: '/accounting/reports/cash-flow',
      title: 'Cash flow',
      definition: 'Cash in and cash out of a period.',
    });
    expect(STATEMENT_LINKS).toContainEqual({
      href: '/accounting/reports/projects',
      title: 'Project profitability',
      definition: 'Income and cost of each project.',
    });
  });

  it('resolves a period id and a date range to statement dates', () => {
    expect(resolvePeriod('11111111-1111-4111-8111-111111111111', YEARS, '2025-08-01')).toEqual({
      from: '2025-07-17',
      to: '2025-08-16',
      value: { kind: 'period', periodId: '11111111-1111-4111-8111-111111111111' },
    });
    expect(resolvePeriod('2025-08-01..2025-08-31', YEARS, '2025-08-01')).toEqual({
      from: '2025-08-01',
      to: '2025-08-31',
      value: { kind: 'range', from: '2025-08-01', to: '2025-08-31' },
    });
  });

  it('defaults to the period holding today or today when no period holds today', () => {
    expect(resolvePeriod(undefined, YEARS, '2025-08-01')).toEqual({
      from: '2025-07-17',
      to: '2025-08-16',
      value: { kind: 'period', periodId: '11111111-1111-4111-8111-111111111111' },
    });
    expect(resolvePeriod(undefined, [], '2026-12-15')).toEqual({
      from: '2026-12-15',
      to: '2026-12-15',
      value: { kind: 'range', from: '2026-12-15', to: '2026-12-15' },
    });
  });

  it('writes status rows, comparison headers, and indented statement lines', () => {
    expect(statementCsv(STATEMENT, 'Profit and loss')).toEqual([
      ['Statement', 'Profit and loss'],
      ['Period', '2025-07-17', '2025-08-16'],
      ['Status', 'The books are in trial. Figures can still change.'],
      ['Status', 'Not reviewed by an accountant'],
      ['Line', 'Label', 'Amount (NPR)', 'Comparison (NPR)'],
      ['1', 'Income', '500.00', '400.00'],
      ['2', '  Net profit', '500.00', '400.00'],
    ]);
    expect(
      statementCsv({ ...STATEMENT, compareFrom: null, compareTo: null }, 'Profit and loss')[4],
    ).toEqual(['Line', 'Label', 'Amount (NPR)']);
  });
});
