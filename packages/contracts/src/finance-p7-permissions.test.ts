import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ROLE_PERMISSIONS,
  FINANCE_P7_PERMISSIONS,
  PERMISSIONS,
  ROLE_KEYS,
  type RoleKey,
} from './authz.js';

const FINANCE_KEYS = [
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
  'ap.read',
  'payables.payout.record',
  'payables.payout.confirm',
  'bank.read',
  'bank.entry.record',
  'bank.entry.confirm',
  'bank.statement.import',
  'bank.reconcile',
  'tax.register.read',
  'tax.return.prepare',
  'tax.return.file',
  'fx.revalue',
  'asset.read',
  'asset.write',
  'asset.depreciate',
  'payroll.config.write',
  'payroll.salary.read',
  'payroll.salary.write',
  'payroll.run.read',
  'payroll.run.prepare',
  'payroll.payslip.publish',
  'payroll.payslip.read',
  'payroll.report.read',
  'payroll.payout.read',
];

const financeKeys = new Set<string>(FINANCE_KEYS);
const ownPayslip = { 'payroll.payslip.read': 'own' };

const FINANCE_ROLE_KEYS = [
  'gl.account.read',
  'gl.account.write',
  'gl.rules.write',
  'gl.journal.read',
  'gl.report.read',
  'gl.journal.prepare',
  'gl.books.manage',
  'gl.exception.resolve',
  'gl.period.close',
  'gl.period.post_soft_closed',
  'ap.read',
  'payables.payout.record',
  'payables.payout.confirm',
  'bank.read',
  'bank.entry.record',
  'bank.entry.confirm',
  'bank.statement.import',
  'bank.reconcile',
  'tax.register.read',
  'tax.return.prepare',
  'tax.return.file',
  'fx.revalue',
  'asset.read',
  'asset.write',
  'asset.depreciate',
];
const ACCOUNTANT_KEYS = [
  'gl.account.read',
  'gl.account.write',
  'gl.rules.write',
  'gl.journal.read',
  'gl.report.read',
  'gl.journal.prepare',
  'ap.read',
  'payables.payout.record',
  'bank.read',
  'bank.entry.record',
  'bank.statement.import',
  'bank.reconcile',
  'tax.register.read',
  'tax.return.prepare',
  'asset.read',
  'asset.write',
];
const MANAGEMENT_KEYS = ['gl.account.read', 'gl.journal.read', 'gl.report.read', 'ap.read'];

const atAll = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, 'all']));

const EXPECTED: Record<RoleKey, Record<string, string>> = {
  founder: atAll(FINANCE_KEYS),
  management: { ...atAll(MANAGEMENT_KEYS), ...ownPayslip },
  finance: { ...atAll(FINANCE_ROLE_KEYS), ...ownPayslip },
  accountant: { ...atAll(ACCOUNTANT_KEYS), ...ownPayslip },
  sales: ownPayslip,
  marketing: ownPayslip,
  customer_user: {},
  customer_admin: {},
  vendor_user: {},
  pmo: ownPayslip,
  operations_head: { 'asset.read': 'all', ...ownPayslip },
  procurement: ownPayslip,
  warehouse: ownPayslip,
  operations_officer: ownPayslip,
  hr: ownPayslip,
};

describe('P7 Finance permissions (F00)', () => {
  it('declares the 35 Finance keys in ledger order, after the P5 block', () => {
    expect(FINANCE_P7_PERMISSIONS).toEqual(FINANCE_KEYS);
    const all = PERMISSIONS as readonly string[];
    const start = all.indexOf('gl.account.read');
    expect(start).toBeGreaterThan(all.indexOf('portal.users.manage'));
    expect(start).toBeGreaterThan(all.indexOf('people.retention.manage'));
    expect(all.slice(start, start + 35)).toEqual(FINANCE_KEYS);
    expect(all.indexOf('project.handover.read')).toBe(80);
  });

  it.each(ROLE_KEYS)('gives each role exactly its default Finance keys: %s', (role) => {
    const held = Object.fromEntries(
      Object.entries(DEFAULT_ROLE_PERMISSIONS[role]).filter(([key]) => financeKeys.has(key)),
    );
    expect(held).toEqual(EXPECTED[role]);
  });

  it('gives no payroll key to any role but the Founder, except own payslips', () => {
    const payroll = FINANCE_KEYS.filter(
      (key) => key.startsWith('payroll.') && key !== 'payroll.payslip.read',
    );
    for (const role of ROLE_KEYS.filter((r) => r !== 'founder')) {
      const grants = DEFAULT_ROLE_PERMISSIONS[role] as Record<string, string | undefined>;
      for (const key of payroll) expect(grants[key], `${role} ${key}`).toBeUndefined();
    }
  });
});
