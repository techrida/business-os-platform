// Ledger rule A14: the enum arrays of the leave tables and of their contracts are one list (P7 unit H11, test R1).
import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('leave enums', () => {
  it('R1 the db and contracts leave arrays are equal', () => {
    expect(db.LEAVE_TYPE_STATUSES).toEqual(contracts.LEAVE_TYPE_STATUSES);
    expect(db.LEAVE_TYPE_KEYS).toEqual(contracts.LEAVE_TYPE_KEYS);
    expect(db.LEAVE_ACCRUAL_METHODS).toEqual(contracts.LEAVE_ACCRUAL_METHODS);
    expect(db.LEAVE_PAYROLL_IMPACTS).toEqual(contracts.LEAVE_PAYROLL_IMPACTS);
    expect(db.LEAVE_YEAR_BASES).toEqual(contracts.LEAVE_YEAR_BASES);
    expect(db.LEAVE_YEAR_STATUSES).toEqual(contracts.LEAVE_YEAR_STATUSES);
    expect(db.LEAVE_BALANCE_ENTRY_KINDS).toEqual(contracts.LEAVE_BALANCE_ENTRY_KINDS);
    expect(db.LEAVE_BALANCE_SOURCE_TYPES).toEqual(contracts.LEAVE_BALANCE_SOURCE_TYPES);
    expect(db.LEAVE_ACCRUAL_RUN_STATUSES).toEqual(contracts.LEAVE_ACCRUAL_RUN_STATUSES);
  });
});
