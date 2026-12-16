import type { ReportLink } from '../../reports/report-link';

/** Finance's links on the reports hub (names/finance/keys.md section 12). F12 owns the `finance` group. */
export const FINANCE_REPORT_LINKS: readonly ReportLink[] = [
  {
    key: 'trial_balance',
    title: 'Trial balance',
    definition: 'Debit and credit totals of every ledger account in a period.',
    group: 'finance',
    permission: 'gl.report.read',
    href: '/accounting/trial-balance',
  },
  {
    key: 'profit_and_loss',
    title: 'Profit and loss',
    definition: 'Income and expenses of a period.',
    group: 'finance',
    permission: 'gl.report.read',
    href: '/accounting/reports/profit-and-loss',
  },
  {
    key: 'balance_sheet',
    title: 'Balance sheet',
    definition: 'Assets, liabilities and equity on a date.',
    group: 'finance',
    permission: 'gl.report.read',
    href: '/accounting/reports/balance-sheet',
  },
  {
    key: 'tds_registers',
    title: 'TDS registers',
    definition: 'Tax deducted at source, by period and by party.',
    group: 'finance',
    permission: 'tax.register.read',
    href: '/tax/tds',
  },
  {
    key: 'cash_flow',
    title: 'Cash flow',
    definition: 'Cash in and cash out of a period.',
    group: 'finance',
    permission: 'gl.report.read',
    href: '/accounting/reports/cash-flow',
  },
  {
    key: 'project_profitability',
    title: 'Project profitability',
    definition: 'Income and cost of each project.',
    group: 'finance',
    permission: 'gl.report.read',
    href: '/accounting/reports/projects',
  },
];
