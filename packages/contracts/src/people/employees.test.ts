// Employee and my-record contracts (P7 unit H02): what the create body refuses, the field groups of the employee DTO,
// the list query, and the empty my-record and work-summary answers.
import { describe, expect, it } from 'vitest';

import { CreateEmployeeBodySchema } from './employees.js';

describe('employee contracts', () => {
  it('C1 the create body refuses what HR must not save', () => {
    const minimal = { employeeNo: 'E-0001', legalName: 'Anita Break', employmentType: 'permanent' };
    expect(CreateEmployeeBodySchema.safeParse(minimal).success).toBe(true);
    for (const bad of [
      { ...minimal, legalName: ' ' },
      { ...minimal, workEmail: 'x' },
      { ...minimal, employmentType: 'casual' },
      { ...minimal, salary: 100 },
    ]) {
      expect(CreateEmployeeBodySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
