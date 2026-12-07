// The performance status arrays of @bos/db and @bos/contracts are the same lists (P7 unit H24; ledger rule A14).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/performance/performance.enums.test.ts
import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('performance enums', () => {
  it('R3 the db and contracts performance arrays are equal', () => {
    expect(db.PERFORMANCE_TEMPLATE_STATUSES).toEqual(contracts.PERFORMANCE_TEMPLATE_STATUSES);
    expect(db.PERFORMANCE_TEMPLATE_VERSION_STATUSES).toEqual(
      contracts.PERFORMANCE_TEMPLATE_VERSION_STATUSES,
    );
    expect(db.PERFORMANCE_CYCLE_STATUSES).toEqual(contracts.PERFORMANCE_CYCLE_STATUSES);
    expect(db.PERFORMANCE_REVIEW_STATUSES).toEqual(contracts.PERFORMANCE_REVIEW_STATUSES);
  });
});
