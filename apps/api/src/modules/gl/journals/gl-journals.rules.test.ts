import { describe, expect, it } from 'vitest';

import { canSeeEmployee, journalSourceHref } from './gl-journals.rules';

describe('journal display rules', () => {
  it('links known sources and leaves unsupported sources unlinked', () => {
    expect(journalSourceHref('tax_invoice', 'id')).toBe('/invoices/id');
    expect(journalSourceHref('vendor_payment', 'id')).toBe('/payables/payouts/id');
    expect(journalSourceHref('tax_payout', 'x')).toBe('/payables/payouts/x');
    expect(journalSourceHref('tax_return', 'x')).toBeNull();
    expect(journalSourceHref('allocation', 'id')).toBeNull();
  });

  it('uses the payroll grant only for payroll journals', () => {
    expect(canSeeEmployee('payroll', { payrollRunRead: true, expenseRead: false })).toBe(true);
    expect(canSeeEmployee('payroll', { payrollRunRead: false, expenseRead: true })).toBe(false);
    expect(canSeeEmployee('system', { payrollRunRead: false, expenseRead: true })).toBe(true);
  });
});
