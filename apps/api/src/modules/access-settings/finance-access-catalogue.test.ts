// The Finance rows of Settings > Access (F00, names/finance/keys.md 1a and 1c).
import type { Permission } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ACCESS_PERMISSION_GROUPS,
  MAKER_CHECKER_CONFLICTS,
  PERMISSION_BY_KEY,
  isScopeAllowedForRole,
} from './access-catalogue';

const FINANCE_LABELS = [
  ['gl.account.read', 'See the chart of accounts'],
  ['gl.account.write', 'Change the chart of accounts'],
  ['gl.rules.write', 'Change posting rules'],
  ['gl.journal.read', 'See journals and account ledgers'],
  ['gl.report.read', 'See the trial balance and statements'],
  ['gl.journal.prepare', 'Prepare manual journals'],
  ['gl.books.manage', 'Start, rebuild and check the books'],
  ['gl.exception.resolve', 'Retry or ignore posting exceptions'],
  ['gl.books.open', 'Open the books'],
  ['gl.period.close', 'Close and reopen accounting periods'],
  ['gl.period.post_soft_closed', 'Post into a soft-closed period'],
  ['ap.read', 'See payables aging'],
  ['payables.payout.record', 'Record payments made'],
  ['payables.payout.confirm', 'Confirm payments made'],
  ['bank.read', 'See bank and cash accounts'],
  ['bank.entry.record', 'Record bank entries'],
  ['bank.entry.confirm', 'Confirm bank entries'],
  ['bank.statement.import', 'Import bank statements'],
  ['bank.reconcile', 'Reconcile bank accounts'],
  ['tax.register.read', 'See TDS registers and VAT returns'],
  ['tax.return.prepare', 'Prepare VAT returns'],
  ['tax.return.file', 'File VAT returns and record tax payments'],
  ['fx.revalue', 'Run currency revaluation'],
  ['asset.read', 'See fixed assets'],
  ['asset.write', 'Add and change fixed assets'],
  ['asset.depreciate', 'Run depreciation'],
  ['payroll.config.write', 'Change payroll components and tables'],
  ['payroll.salary.read', 'See salaries'],
  ['payroll.salary.write', 'Change salaries'],
  ['payroll.run.read', 'See payroll runs'],
  ['payroll.run.prepare', 'Prepare payroll runs'],
  ['payroll.payslip.publish', 'Publish payslips'],
  ['payroll.payslip.read', 'See own payslips'],
  ['payroll.report.read', 'See payroll reports'],
  ['payroll.payout.read', 'See salary payments and payroll bank accounts'],
] as const;

const FINANCE_GROUPS: readonly (readonly [string, string, readonly Permission[]])[] = [
  [
    'payments_made',
    'Payments made',
    ['ap.read', 'payables.payout.record', 'payables.payout.confirm'],
  ],
  [
    'general_ledger',
    'Ledger',
    [
      'gl.account.read',
      'gl.account.write',
      'gl.rules.write',
      'gl.journal.read',
      'gl.report.read',
      'gl.journal.prepare',
      'gl.books.manage',
      'gl.exception.resolve',
      'gl.books.open',
      'gl.period.close',
      'gl.period.post_soft_closed',
      'fx.revalue',
    ],
  ],
  [
    'bank',
    'Bank and cash',
    [
      'bank.read',
      'bank.entry.record',
      'bank.entry.confirm',
      'bank.statement.import',
      'bank.reconcile',
    ],
  ],
  ['tax_returns', 'Tax returns', ['tax.register.read', 'tax.return.prepare', 'tax.return.file']],
  ['fixed_assets', 'Fixed assets', ['asset.read', 'asset.write', 'asset.depreciate']],
  [
    'payroll',
    'Payroll',
    [
      'payroll.config.write',
      'payroll.salary.read',
      'payroll.salary.write',
      'payroll.run.read',
      'payroll.run.prepare',
      'payroll.payslip.publish',
      'payroll.payslip.read',
      'payroll.report.read',
      'payroll.payout.read',
    ],
  ],
];

const FINANCE_PAIRS = [
  {
    permissions: ['payables.payout.record', 'payables.payout.confirm'],
    message: 'Recording and confirming payments made are normally kept separate.',
    actionText: 'record and confirm a payment made',
    noun: 'payment',
  },
  {
    permissions: ['bank.entry.record', 'bank.entry.confirm'],
    message: 'Recording and confirming bank entries are normally kept separate.',
    actionText: 'record and confirm a bank entry',
    noun: 'bank entry',
  },
  {
    permissions: ['payroll.run.prepare', 'payroll.payslip.publish'],
    message: 'Preparing a payroll run and publishing its payslips are normally kept separate.',
    actionText: 'prepare a run and publish its payslips',
    noun: 'payroll run',
  },
];

describe('Finance access catalogue (F00)', () => {
  it.each(FINANCE_LABELS)(
    'catalogues every Finance key with its ledger label: %s',
    (key, label) => {
      const expected =
        key === 'payroll.payslip.read'
          ? { label: 'See own payslips', kind: 'record', scopesFor: { staff: ['own'], portal: [] } }
          : { label, kind: 'onOff', scopesFor: { staff: ['all'], portal: [] } };
      expect(PERMISSION_BY_KEY.get(key)).toMatchObject(expected);
    },
  );

  it.each(FINANCE_GROUPS)(
    'puts the Finance keys in their six groups: %s',
    (key, label, permissions) => {
      expect(ACCESS_PERMISSION_GROUPS.find((g) => g.key === key)).toEqual({
        key,
        label,
        permissions,
      });
    },
  );

  it('adds the three Finance maker and checker pairs', () => {
    for (const pair of FINANCE_PAIRS) expect(MAKER_CHECKER_CONFLICTS).toContainEqual(pair);
  });

  it('offers own payslips at the own reach only', () => {
    expect(isScopeAllowedForRole('hr', 'payroll.payslip.read', 'own')).toBe(true);
    expect(isScopeAllowedForRole('finance', 'payroll.payslip.read', 'own')).toBe(true);
    expect(isScopeAllowedForRole('finance', 'payroll.payslip.read', 'all')).toBe(false);
  });
});
