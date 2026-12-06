// The value lists of the period, books and sign-off tables live twice: in @bos/contracts (posting/books.ts) and in
// @bos/db (schema/gl-periods.ts, gl-books.ts), because @bos/db does not depend on @bos/contracts (P7 unit F01).
import {
  ADVISER_SIGNOFF_AREAS,
  FISCAL_PERIOD_STATUSES,
  FISCAL_YEAR_STATUSES,
  GL_BOOKS_STATES,
  LATE_DATE_POLICIES,
} from '@bos/contracts';
import {
  ADVISER_SIGNOFF_AREAS as DB_ADVISER_SIGNOFF_AREAS,
  FISCAL_PERIOD_STATUSES as DB_FISCAL_PERIOD_STATUSES,
  FISCAL_YEAR_STATUSES as DB_FISCAL_YEAR_STATUSES,
  GL_BOOKS_STATES as DB_GL_BOOKS_STATES,
  LATE_DATE_POLICIES as DB_LATE_DATE_POLICIES,
} from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('posting contract value lists', () => {
  it('keeps the posting contract value lists of @bos/contracts equal to @bos/db', () => {
    expect(FISCAL_YEAR_STATUSES).toEqual(DB_FISCAL_YEAR_STATUSES);
    expect(FISCAL_PERIOD_STATUSES).toEqual(DB_FISCAL_PERIOD_STATUSES);
    expect(GL_BOOKS_STATES).toEqual(DB_GL_BOOKS_STATES);
    expect(LATE_DATE_POLICIES).toEqual(DB_LATE_DATE_POLICIES);
    expect(ADVISER_SIGNOFF_AREAS).toEqual(DB_ADVISER_SIGNOFF_AREAS);
  });
});
