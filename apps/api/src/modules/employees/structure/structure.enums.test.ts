// The structure enum arrays of @bos/db and @bos/contracts are the same lists (P7 unit H03; ledger rule A14).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/employees/structure/structure.enums.test.ts
import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('structure enums', () => {
  it('C1 the structure enums equal the database enums', () => {
    expect(db.POSITION_STATUSES).toEqual(contracts.POSITION_STATUSES);
    expect(db.MANAGER_ASSIGNMENT_KINDS).toEqual(contracts.MANAGER_ASSIGNMENT_KINDS);
  });
});
