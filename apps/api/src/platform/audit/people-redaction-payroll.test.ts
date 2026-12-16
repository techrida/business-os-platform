// Unit tests of the payroll audit rules of the People deny filter (P7 F28; test U2). Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/people-redaction-payroll.test.ts
import {
  type AuditEventDto,
  AuditEventDtoSchema,
  PERMISSIONS,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import {
  eventsVisibleUnder,
  PEOPLE_AUDIT_RECORD_TYPES,
  PEOPLE_AUDIT_RULES,
} from './people-redaction.js';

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
    grants: new Map<Permission, Scope>(granted.map((p) => [p, scope])),
  };
}

let seq = 0;
function event(entityType: string): AuditEventDto {
  seq += 1;
  const after = { id: id(100 + seq) };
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
    action: `${entityType}.insert`,
    entityType,
    entityId: id(100 + seq),
    before: null,
    after,
    meta: null,
    canonical: { before: null, after: JSON.stringify(after), meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}

const RUN_TYPES = [
  'payroll_components',
  'payroll_component_versions',
  'payroll_tables',
  'payroll_runs',
  'payroll_exceptions',
  'payslips',
  'payslip_lines',
];
const SALARY_TYPES = ['salary_structures', 'employee_salaries'];
const ALL_TYPES = [...RUN_TYPES, ...SALARY_TYPES];

describe('payroll audit rules (F28)', () => {
  it('U2 payroll rows reach only the matching payroll key at scope all', () => {
    const events = ALL_TYPES.map((type) => event(type));
    const typesOf = (items: AuditEventDto[]) => items.map((item) => item.entityType);
    const visible = (principal: Principal) =>
      typesOf(eventsVisibleUnder(PEOPLE_AUDIT_RULES, PEOPLE_AUDIT_RECORD_TYPES, principal, events));

    expect(visible(staff(['audit.read']))).toEqual([]);
    expect(visible(staff(['audit.read', 'payroll.run.read']))).toEqual(RUN_TYPES);
    expect(visible(staff(['audit.read', 'payroll.salary.read']))).toEqual(SALARY_TYPES);
    expect(visible(staff(['audit.read', 'payroll.run.read'], 'own'))).toEqual([]);
    expect(visible(staff([...PERMISSIONS]))).toEqual(ALL_TYPES);
  });
});
