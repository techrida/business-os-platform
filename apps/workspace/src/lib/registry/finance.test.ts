import { PERMISSIONS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { FINANCE_NAV, FINANCE_NAV_TABS, FINANCE_SETTINGS } from './finance';

// names/finance/ui.md 1a, 1b and 1c (F00): declared now, shown only when each owning unit ships its page. The two
// core.tax tabs (VAT return, TDS) are F21's and F20's, added once X-U02 creates the core.tax hub (R-72).
const NAV_IDS = ['finance.bank', 'finance.ledger', 'finance.assets', 'finance.period-close'];
const TAB_IDS = [
  'finance.payments.vendor',
  'finance.payments.employee',
  'finance.payments.due',
  'finance.payments.aging',
  'finance.payments.batches',
  'finance.tax.vat-return',
  'finance.tax.tds',
  'finance.bank.accounts',
  'finance.bank.statements',
  'finance.bank.reconciliations',
  'finance.bank.unassigned',
  'finance.ledger.journals',
  'finance.ledger.accounts',
  'finance.ledger.trial-balance',
  'finance.ledger.manual-journals',
  'finance.ledger.statements',
  'finance.ledger.books',
  'finance.close.periods',
  'finance.close.checklist',
  'finance.close.revaluation',
  'finance.payroll.runs',
  'finance.payroll.payslips',
  'finance.payroll.setup',
  'finance.payroll.reports',
  'finance.my-record.payslips',
];
const SETTINGS_IDS = ['books-defaults', 'posting-rules', 'report-layouts', 'stock-valuation'];
const READY_TABS = new Set<string>([
  'finance.payments.employee',
  'finance.payroll.setup',
  'finance.payroll.runs',
  'finance.payroll.payslips',
  'finance.payroll.reports',
  'finance.my-record.payslips',
]);

describe('Finance registry rows (F00)', () => {
  it('declares the Finance sidebar entries, tabs and settings sections, showing shipped units', () => {
    expect(FINANCE_NAV.map((row) => row.id)).toEqual(NAV_IDS);
    expect(FINANCE_NAV_TABS.map((row) => row.id)).toEqual(TAB_IDS);
    expect(FINANCE_SETTINGS.map((row) => row.id)).toEqual(SETTINGS_IDS);
    const p7Nav = new Set([
      'finance.bank',
      'finance.assets',
      'finance.ledger',
      'finance.period-close',
    ]);
    for (const row of FINANCE_NAV) {
      expect(row.phase, row.id).toBe(p7Nav.has(row.id) ? 'P7' : 'later');
      expect(row.group, row.id).toBe('finance');
    }
    // Shipped: chart and periods (F04/F05), journals and trial balance (F09), manual journals (F10),
    // vendor payments (F11), payment batches (F14), bank and cash (F17), TDS (F20), FX revaluation (F22),
    // statements and layouts (F26), posting rules (F34), stock valuation (F35), bank reconciliation (F19),
    // and the close checklist (F25).
    const shipped = new Set([
      'finance.payments.vendor',
      'finance.payments.due',
      'finance.payments.aging',
      'finance.payments.batches',
      'finance.tax.vat-return',
      'finance.tax.tds',
      'finance.bank.accounts',
      'finance.bank.statements',
      'finance.bank.reconciliations',
      'finance.bank.unassigned',
      'finance.ledger.journals',
      'finance.ledger.accounts',
      'finance.ledger.trial-balance',
      'finance.ledger.statements',
      'finance.ledger.books',
      'finance.close.periods',
      'finance.close.checklist',
      'finance.close.revaluation',
      'books-defaults',
      'finance.ledger.manual-journals',
      'posting-rules',
      'report-layouts',
      'stock-valuation',
    ]);
    for (const row of [...FINANCE_NAV_TABS, ...FINANCE_SETTINGS])
      expect(row.ready, row.id).toBe(shipped.has(row.id) || READY_TABS.has(row.id));
    for (const row of [...FINANCE_NAV, ...FINANCE_NAV_TABS]) expect(row.id).toMatch(/^finance\./);
    const hrefs = FINANCE_NAV_TABS.map((row) => row.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it('names only real permissions', () => {
    const known = new Set<string>(PERMISSIONS);
    for (const row of [...FINANCE_NAV, ...FINANCE_NAV_TABS, ...FINANCE_SETTINGS]) {
      const permission = row.permission;
      const names =
        permission === undefined ? [] : typeof permission === 'string' ? [permission] : permission;
      for (const name of names) expect(known.has(name), `${row.id} ${name}`).toBe(true);
    }
  });
});
