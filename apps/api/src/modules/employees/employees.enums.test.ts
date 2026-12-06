// The employee enum arrays of @bos/db and @bos/contracts are the same lists (P7 unit H02; ledger rule A14).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.enums.test.ts
import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('employee enums', () => {
  it('R6 the db and contracts enum arrays are equal', () => {
    expect(db.EMPLOYMENT_TYPES).toEqual(contracts.EMPLOYMENT_TYPES);
    expect(db.EMPLOYEE_STATUSES).toEqual(contracts.EMPLOYEE_STATUSES);
    expect(db.EMPLOYEE_GENDERS).toEqual(contracts.EMPLOYEE_GENDERS);
    expect(db.EMPLOYEE_IDENTIFIER_KINDS).toEqual(contracts.EMPLOYEE_IDENTIFIER_KINDS);
    expect(db.EMPLOYEE_BANK_ACCOUNT_STATUSES).toEqual(contracts.EMPLOYEE_BANK_ACCOUNT_STATUSES);
  });
});
