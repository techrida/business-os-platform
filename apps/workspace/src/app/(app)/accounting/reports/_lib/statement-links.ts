import type { FiscalYearDto, StatementDto } from '@bos/contracts';

import { isGuid } from '@/components/p2/customers/format';
import type { PeriodPickerValue } from '@/components/ui/period-picker-param';

export function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export interface StatementLink {
  href: string;
  title: string;
  definition: string;
}

export const STATEMENT_LINKS: readonly StatementLink[] = [
  {
    href: '/accounting/reports/profit-and-loss',
    title: 'Profit and loss',
    definition: 'Income and expenses of a period.',
  },
  {
    href: '/accounting/reports/balance-sheet',
    title: 'Balance sheet',
    definition: 'Assets, liabilities and equity on a date.',
  },
  {
    href: '/accounting/reports/cash-flow',
    title: 'Cash flow',
    definition: 'Cash in and cash out of a period.',
  },
  {
    href: '/accounting/reports/projects',
    title: 'Project profitability',
    definition: 'Income and cost of each project.',
  },
];

const DATE_RANGE = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;

function validIsoDate(value: string): boolean {
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function statementPeriodParam(raw: string | undefined): PeriodPickerValue | null {
  if (!raw) return null;
  if (isGuid(raw)) return { kind: 'period', periodId: raw };
  const match = DATE_RANGE.exec(raw);
  if (!match) return null;
  const from = match[1]!;
  const to = match[2]!;
  if (!validIsoDate(from) || !validIsoDate(to) || from > to) return null;
  return { kind: 'range', from, to };
}

function findPeriod(years: readonly FiscalYearDto[], periodId: string) {
  for (const year of years) {
    const period = year.periods.find((item) => item.id === periodId);
    if (period) return period;
  }
  return null;
}

function periodHoldingToday(years: readonly FiscalYearDto[], today: string) {
  for (const year of years) {
    const period = year.periods.find((item) => item.startDate <= today && today <= item.endDate);
    if (period) return period;
  }
  return null;
}

/** Resolves a period id or date range; defaults to today's fiscal period or today itself. */
export function resolvePeriod(
  param: string | undefined,
  years: readonly FiscalYearDto[],
  today: string,
): { from: string; to: string; value: PeriodPickerValue } {
  const parsed = statementPeriodParam(param);
  if (parsed?.kind === 'range') {
    return { from: parsed.from, to: parsed.to, value: parsed };
  }
  if (parsed?.kind === 'period') {
    const period = findPeriod(years, parsed.periodId);
    if (period) {
      return {
        from: period.startDate,
        to: period.endDate,
        value: { kind: 'period', periodId: period.id },
      };
    }
  }

  const period = periodHoldingToday(years, today);
  if (period) {
    return {
      from: period.startDate,
      to: period.endDate,
      value: { kind: 'period', periodId: period.id },
    };
  }
  return { from: today, to: today, value: { kind: 'range', from: today, to: today } };
}

/** CSV rows for the same statement content shown on screen. */
export function statementCsv(dto: StatementDto, title: string): string[][] {
  const compared = dto.compareTo !== null;
  const rows: string[][] = [
    ['Statement', title],
    ['Period', dto.from ?? '', dto.to],
  ];
  if (dto.booksState !== 'live') {
    rows.push(['Status', 'The books are in trial. Figures can still change.']);
  }
  if (!dto.reviewed) rows.push(['Status', 'Not reviewed by an accountant']);
  rows.push(
    compared
      ? ['Line', 'Label', 'Amount (NPR)', 'Comparison (NPR)']
      : ['Line', 'Label', 'Amount (NPR)'],
  );
  for (const line of dto.lines) {
    const row = [String(line.lineNo), `${'  '.repeat(line.depth)}${line.label}`, line.amountNpr];
    if (compared) row.push(line.compareNpr ?? '');
    rows.push(row);
  }
  return rows;
}
