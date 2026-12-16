// Unit test of the employee payout audit row rule (P7 unit F16). Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/people-redaction-payouts.test.ts
import {
  type AuditEventDto,
  AuditEventDtoSchema,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import { PEOPLE_AUDIT_RECORD_TYPES, peopleEventsVisibleTo } from './people-redaction';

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
