// Unit tests of the payroll audit rules of the People deny filter (P7 F28; test U2). Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/people-redaction-payroll.test.ts
import { type AuditEventDto, PERMISSIONS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import {
  eventsVisibleUnder,
  PEOPLE_AUDIT_RECORD_TYPES,
  PEOPLE_AUDIT_RULES,
} from './people-redaction.js';
import { event, staff } from './people-redaction.test-helpers';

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
