// The ledger core value lists of @bos/contracts and @bos/db must stay equal (P7 unit F03): @bos/db cannot import
// contracts, so each package declares them and the CHECK constraints of 0520 follow the @bos/db copy.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/ledger/gl-enums.test.ts
import {
  CASH_FLOW_TAGS,
  GL_ACCOUNT_STATUSES,
  GL_ACCOUNT_TYPES,
  GL_SIDES,
  JOURNAL_TYPES,
} from '@bos/contracts';
import {
  CASH_FLOW_TAGS as DB_CASH_FLOW_TAGS,
  GL_ACCOUNT_STATUSES as DB_GL_ACCOUNT_STATUSES,
  GL_ACCOUNT_TYPES as DB_GL_ACCOUNT_TYPES,
  GL_SIDES as DB_GL_SIDES,
  JOURNAL_TYPES as DB_JOURNAL_TYPES,
} from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('ledger core value lists', () => {
  it('keeps the five ledger core value lists of @bos/contracts equal to @bos/db', () => {
    expect(GL_ACCOUNT_TYPES).toEqual(DB_GL_ACCOUNT_TYPES);
    expect(GL_SIDES).toEqual(DB_GL_SIDES);
    expect(GL_ACCOUNT_STATUSES).toEqual(DB_GL_ACCOUNT_STATUSES);
    expect(CASH_FLOW_TAGS).toEqual(DB_CASH_FLOW_TAGS);
    expect(JOURNAL_TYPES).toEqual(DB_JOURNAL_TYPES);
  });
});
