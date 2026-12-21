// The payroll-input enum arrays of @bos/db and @bos/contracts are the same lists (P7 H23, ledger rule A14). It lives
// here, not in packages/contracts, because @bos/contracts does not depend on @bos/db.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/payroll-inputs.enums.test.ts
import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('payroll input enums', () => {
  it('C1 the enum arrays equal the database arrays', () => {
    expect(contracts.PAYROLL_MANUAL_INPUT_KINDS).toEqual(db.PAYROLL_MANUAL_INPUT_KINDS);
    expect(contracts.PAYROLL_MANUAL_INPUT_STATUSES).toEqual(db.PAYROLL_MANUAL_INPUT_STATUSES);
    expect(contracts.PAYROLL_REGISTER_STATUSES).toEqual(db.PAYROLL_REGISTER_STATUSES);
    expect(contracts.PAYROLL_INPUT_LINE_KINDS).toEqual(db.PAYROLL_INPUT_LINE_KINDS);
    expect(contracts.PAYROLL_INPUT_LINE_UNITS).toEqual(db.PAYROLL_INPUT_LINE_UNITS);
    expect(contracts.PAYROLL_INPUT_SOURCE_TYPES).toEqual(db.PAYROLL_INPUT_SOURCE_TYPES);
    expect(contracts.PAYROLL_INPUT_EXCEPTION_CODES).toEqual(db.PAYROLL_INPUT_EXCEPTION_CODES);
    expect(contracts.PAYROLL_INPUT_EXCEPTION_SEVERITIES).toEqual(
      db.PAYROLL_INPUT_EXCEPTION_SEVERITIES,
    );
  });
});
