// Contracts of salary structures and protected salaries (P7 unit F29; tests C1, C2).
// Run with: pnpm --filter @bos/contracts exec vitest run src/payroll/salaries.test.ts
import { describe, expect, it } from 'vitest';

import { ChangeEmployeeSalaryBodySchema } from './salaries.js';
import {
  EMPLOYEE_SALARY_STATUSES as CONTRACT_EMPLOYEE_SALARY_STATUSES,
  SALARY_STRUCTURE_STATUSES as CONTRACT_SALARY_STRUCTURE_STATUSES,
} from './salaries.js';

describe('salary contracts (F29)', () => {
  it('C1 a salary change needs at least one amount and a reason', () => {
    const body = {
      effectiveFrom: '2026-11-01',
      structureId: '11111111-1111-4111-8111-111111111111',
      amounts: [{ componentId: '22222222-2222-4222-8222-222222222222', amount: '123456.78' }],
      reason: 'Promotion',
    };
    expect(ChangeEmployeeSalaryBodySchema.safeParse(body).success).toBe(true);
    expect(ChangeEmployeeSalaryBodySchema.safeParse({ ...body, amounts: [] }).success).toBe(false);
    expect(ChangeEmployeeSalaryBodySchema.safeParse({ ...body, reason: ' ' }).success).toBe(false);
  });

  it('C2 the status lists of contracts and db are equal', async () => {
    const {
      EMPLOYEE_SALARY_STATUSES: dbSalaryStatuses,
      SALARY_STRUCTURE_STATUSES: dbStructureStatuses,
    } = await import('../../../db/src/schema/payroll-salaries.js');
    expect(CONTRACT_SALARY_STRUCTURE_STATUSES).toEqual(dbStructureStatuses);
    expect(CONTRACT_EMPLOYEE_SALARY_STATUSES).toEqual(dbSalaryStatuses);
  });
});
