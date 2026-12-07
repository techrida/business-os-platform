// The retention enum arrays of @bos/db and @bos/contracts are the same lists (P7 unit H05; ledger rule A14). It lives
// here, not in packages/contracts, because @bos/contracts does not depend on @bos/db.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/people-retention/retention.enums.test.ts
import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('retention enums', () => {
  it('C1 the retention enums equal the database enums', () => {
    expect(contracts.RETENTION_DATA_CLASSES).toEqual(db.RETENTION_DATA_CLASSES);
    expect(contracts.RETENTION_RUN_OUTCOMES).toEqual(db.RETENTION_RUN_OUTCOMES);
  });
});
