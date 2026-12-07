import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('expense enums', () => {
  it('R2 the db and contracts expense arrays are equal', () => {
    expect(db.EXPENSE_CATEGORY_STATUSES).toEqual(contracts.EXPENSE_CATEGORY_STATUSES);
    expect(db.EXPENSE_LIMIT_BASES).toEqual(contracts.EXPENSE_LIMIT_BASES);
    expect(db.EXPENSE_LIMIT_BREACH_ACTIONS).toEqual(contracts.EXPENSE_LIMIT_BREACH_ACTIONS);
    expect(db.EXPENSE_CLAIM_STATUSES).toEqual(contracts.EXPENSE_CLAIM_STATUSES);
    expect(db.EXPENSE_PAYMENT_METHODS).toEqual(contracts.EXPENSE_PAYMENT_METHODS);
    expect(db.EXPENSE_POLICY_FLAGS).toEqual(contracts.EXPENSE_POLICY_FLAGS);
    expect(db.EXPENSE_CURRENCIES).toEqual(contracts.CURRENCIES);
  });
});
