// Who may see a payout (P7 unit F11, AC-12): one redaction function keyed by the kind of payee.
import type { Permission, Scope } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../platform/authz/can';
import { redactPayout } from './payout-redaction';

function principalWith(
  permissions: readonly Permission[],
  scopeOverrides: Partial<Record<Permission, Scope>> = {},
): Principal {
  return {
    userId: '00000000-0000-4000-8000-000000000003',
    zitadelUserId: 'z-user',
    tenantId: '00000000-0000-4000-8000-000000000001',
    organizationId: '00000000-0000-4000-8000-000000000002',
    orgKind: 'staff',
    partyId: null,
    idpOrgId: '00000000-0000-4000-8000-000000000009',
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(permissions.map((p) => [p, scopeOverrides[p] ?? 'all'])),
  };
}

const vendorPayout = { id: 'p1', payeeKind: 'vendor' as const, amount: '400.00' };

describe('redactPayout', () => {
  it('X1 a vendor payout is shown to record or confirm holders and hidden from others', () => {
    expect(redactPayout(principalWith(['payables.payout.record']), vendorPayout, [])).toBe(
      vendorPayout,
    );
    expect(redactPayout(principalWith(['payables.payout.confirm']), vendorPayout, [])).toBe(
      vendorPayout,
    );
    expect(redactPayout(principalWith([]), vendorPayout, [])).toBeNull();
    expect(redactPayout(principalWith(['payment.read']), vendorPayout, [])).toBeNull();
  });

  it('X1 a tax payout shows to payout and tax holders only', () => {
    const taxPayout = { ...vendorPayout, payeeKind: 'tax_authority' as const };
    expect(redactPayout(undefined, taxPayout, [])).toBe(taxPayout);
    expect(redactPayout(principalWith(['payables.payout.confirm']), taxPayout, [])).toBe(taxPayout);
    expect(redactPayout(principalWith(['tax.register.read']), taxPayout, [])).toBe(taxPayout);
    expect(redactPayout(principalWith(['expense.read']), taxPayout, [])).toBeNull();
  });

  it('X2 an unknown payee kind is hidden; a server read sees a vendor payout', () => {
    const unknown = { ...vendorPayout, payeeKind: 'unknown_payee' as never };
    expect(
      redactPayout(
        principalWith(['payables.payout.record', 'payables.payout.confirm']),
        unknown,
        [],
      ),
    ).toBeNull();
    expect(redactPayout(undefined, unknown, [])).toBeNull();
    expect(redactPayout(undefined, vendorPayout, ['payment_request_line'])).toBe(vendorPayout);
  });

  it('X3 an employee payout shows only to payout holders with expense read at all', () => {
    const employeePayout = { ...vendorPayout, payeeKind: 'employee' as const };
    const recordAndExpense = principalWith(['payables.payout.record', 'expense.read']);
    const confirmAndExpense = principalWith(['payables.payout.confirm', 'expense.read']);
    const ownExpense = principalWith(['payables.payout.record', 'expense.read'], {
      'expense.read': 'own',
    });

    expect(redactPayout(undefined, employeePayout, [])).toBe(employeePayout);
    expect(redactPayout(recordAndExpense, employeePayout, ['people_handoff'])).toBe(employeePayout);
    expect(redactPayout(confirmAndExpense, employeePayout, ['people_handoff'])).toBe(
      employeePayout,
    );
    expect(redactPayout(ownExpense, employeePayout, ['people_handoff'])).toBeNull();
    expect(
      redactPayout(principalWith(['expense.read']), employeePayout, ['people_handoff']),
    ).toBeNull();
    expect(redactPayout(recordAndExpense, employeePayout, ['payslip'] as never)).toBeNull();
    expect(redactPayout(recordAndExpense, employeePayout, [])).toBeNull();
  });

  it('X4 a salary payout shows only to payroll holders', () => {
    const salaryPayout = {
      ...vendorPayout,
      payeeKind: 'employee' as const,
      payrollRunId: '00000000-0000-4000-8000-000000000500',
    };
    const recordAndPayroll = principalWith(['payables.payout.record', 'payroll.payout.read']);
    const recordAndExpense = principalWith(['payables.payout.record', 'expense.read']);
    const ownPayroll = principalWith(['payables.payout.record', 'payroll.payout.read'], {
      'payroll.payout.read': 'own',
    });

    expect(redactPayout(undefined, salaryPayout, ['payslip'])).toBe(salaryPayout);
    expect(redactPayout(recordAndPayroll, salaryPayout, ['payslip'])).toBe(salaryPayout);
    expect(redactPayout(recordAndExpense, salaryPayout, ['payslip'])).toBeNull();
    expect(redactPayout(ownPayroll, salaryPayout, ['payslip'])).toBeNull();
  });
});
