// Unit tests of the salary audit row rules (P7 unit F32). Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/people-redaction-salary.test.ts
import {
  type AuditEventDto,
  AuditEventDtoSchema,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import { peopleEventsVisibleTo } from './people-redaction';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const caller = { tenantId: id(1), organizationId: id(2) };

function staff(granted: Permission[], scope: Scope = 'all'): Principal {
  return {
    userId: id(3),
    zitadelUserId: 'z-me',
    tenantId: id(1),
    organizationId: id(2),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: id(9),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((permission) => [permission, scope])),
  };
}

let seq = 0;
function event(
  entityType: string,
  before: unknown,
  after: unknown,
  action?: string,
): AuditEventDto {
  seq += 1;
  const text = (value: unknown) => (value === null ? null : JSON.stringify(value));
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: caller.tenantId,
    organizationId: caller.organizationId,
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: id(3),
    actorDisplayName: 'Asha',
    action: action ?? `${entityType}.${before === null ? 'insert' : 'update'}`,
    entityType,
    entityId: id(100 + seq),
    before,
    after,
    meta: null,
    canonical: { before: text(before), after: text(after), meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}

const runId = id(500);
const payslipId = id(501);

describe('salary audit rows', () => {
  it('A1 salary payout rows need the payroll permission', () => {
    const salaryTrigger = event('payouts', null, {
      payee_kind: 'employee',
      payroll_run_id: runId,
      amount: '45000.00',
    });
    const reimbursementTrigger = event('payouts', null, {
      payee_kind: 'employee',
      payroll_run_id: null,
      amount: '1500.00',
    });
    const vendorTrigger = event('payouts', null, {
      payee_kind: 'vendor',
      payroll_run_id: null,
      amount: '1500.00',
    });
    const salaryService = event(
      'payouts',
      null,
      { payee_kind: 'employee', payroll_run_id: runId, amount: '45000.00' },
      'payables.payout.confirmed',
    );
    const salaryLine = event('payout_lines', null, {
      source_kind: 'payslip',
      payslip_id: payslipId,
      amount: '45000.00',
    });
    const auditOnly = staff(['audit.read']);
    const expenseAll = staff(['audit.read', 'expense.read']);
    const payrollAll = staff(['payroll.payout.read']);

    expect(peopleEventsVisibleTo(auditOnly, [salaryTrigger, salaryService, salaryLine])).toEqual(
      [],
    );
    expect(peopleEventsVisibleTo(auditOnly, [vendorTrigger])).toEqual([vendorTrigger]);
    expect(peopleEventsVisibleTo(expenseAll, [salaryTrigger, salaryService])).toEqual([]);
    expect(peopleEventsVisibleTo(expenseAll, [salaryLine])).toEqual([]);
    expect(peopleEventsVisibleTo(expenseAll, [reimbursementTrigger])).toEqual([
      reimbursementTrigger,
    ]);
    expect(peopleEventsVisibleTo(payrollAll, [salaryTrigger, salaryService, salaryLine])).toEqual([
      salaryTrigger,
      salaryService,
      salaryLine,
    ]);
  });

  it('A3 salary posting events need the payroll permission', () => {
    const salaryPosting = event('posting_events', null, {
      source_type: 'employee_payout',
      source_id: id(600),
      event: 'finance.employee_payout.confirmed',
      payload: { components: [{ key: 'salary', amount: '45000.00' }] },
      reverses_event_id: null,
    });
    const runPosting = event('posting_events', null, {
      source_type: 'payroll_run',
      source_id: runId,
      event: 'finance.payroll_run.locked',
      payload: { components: [{ key: 'net_pay', amount: '75000.00' }] },
      reverses_event_id: null,
    });
    const salaryReversal = event('posting_events', null, {
      source_type: 'employee_payout',
      source_id: id(600),
      event: 'finance.employee_payout.reversed',
      payload: { components: [] },
      reverses_event_id: id(601),
    });
    const bankPosting = event('posting_events', null, {
      source_type: 'bank_entry',
      source_id: id(602),
      event: 'finance.bank_entry.confirmed',
      payload: { components: [{ key: 'bank_charge', amount: '50.00' }] },
      reverses_event_id: null,
    });
    const expensePosting = event('posting_events', null, {
      source_type: 'employee_payout',
      source_id: id(603),
      event: 'finance.employee_payout.confirmed',
      payload: { components: [{ key: 'reimbursement', amount: '1500.00' }] },
      reverses_event_id: null,
    });
    const auditOnly = staff(['audit.read']);
    const expenseAll = staff(['audit.read', 'expense.read']);
    const payrollAll = staff(['payroll.payout.read']);

    expect(peopleEventsVisibleTo(auditOnly, [salaryPosting, runPosting, salaryReversal])).toEqual(
      [],
    );
    expect(peopleEventsVisibleTo(expenseAll, [salaryPosting, runPosting, salaryReversal])).toEqual(
      [],
    );
    expect(peopleEventsVisibleTo(auditOnly, [bankPosting, expensePosting])).toEqual([
      bankPosting,
      expensePosting,
    ]);
    expect(peopleEventsVisibleTo(payrollAll, [salaryPosting, runPosting, salaryReversal])).toEqual([
      salaryPosting,
      runPosting,
      salaryReversal,
    ]);
  });
});
