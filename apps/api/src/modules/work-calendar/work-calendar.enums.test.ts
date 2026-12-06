// Ledger rule A14: the enum arrays of the work calendar tables and of their contracts are one list.
import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('work calendar enums', () => {
  it('the db and contracts enum arrays are equal', () => {
    expect(db.HOLIDAY_KINDS).toEqual(contracts.HOLIDAY_KINDS);
    expect(db.HOLIDAY_AUDIENCES).toEqual(contracts.HOLIDAY_AUDIENCES);
    expect(db.HOLIDAY_YEAR_STATUSES).toEqual(contracts.HOLIDAY_YEAR_STATUSES);
  });
});
