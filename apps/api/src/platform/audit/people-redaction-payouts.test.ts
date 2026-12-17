// Unit test of the employee payout audit row rule (P7 unit F16). Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/people-redaction-payouts.test.ts
import { describe, expect, it } from 'vitest';

import { PEOPLE_AUDIT_RECORD_TYPES, peopleEventsVisibleTo } from './people-redaction';
import { event, staff } from './people-redaction.test-helpers';

describe('employee payout audit redaction', () => {
  it('A1 vendor rows pass; employee payout rows require expense.read at all', () => {
    const vendorPayout = event('payouts', null, { payee_kind: 'vendor', amount: '1500.00' });
    const employeeTrigger = event('payouts', null, {
      payee_kind: 'employee',
      amount: '1500.00',
    });
    const employeeService = event(
      'payouts',
      null,
      { payee_kind: 'employee', amount: '1500.00' },
      'payables.payout.confirmed',
    );
    const employeeLine = event('payout_lines', null, {
      source_kind: 'people_handoff',
      amount: '1500.00',
    });
    const vendorLine = event('payout_lines', null, {
      source_kind: 'payment_request_line',
      amount: '1500.00',
    });
    const rows = [vendorPayout, employeeTrigger, employeeService, employeeLine, vendorLine];

    expect(PEOPLE_AUDIT_RECORD_TYPES.has('payouts')).toBe(true);
    expect(PEOPLE_AUDIT_RECORD_TYPES.has('payout_lines')).toBe(true);
    expect(peopleEventsVisibleTo(staff(['audit.read']), rows)).toEqual([vendorPayout, vendorLine]);
    expect(
      peopleEventsVisibleTo(staff(['audit.read', 'expense.read'], 'own'), [
        employeeTrigger,
        employeeService,
        employeeLine,
      ]),
    ).toEqual([]);
    expect(peopleEventsVisibleTo(staff(['audit.read', 'expense.read']), rows)).toEqual(rows);
  });
});
