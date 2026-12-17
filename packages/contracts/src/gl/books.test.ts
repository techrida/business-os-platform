import { describe, expect, it } from 'vitest';

import {
  IgnoreExceptionBodySchema,
  OPEN_BOOKS_CONFIRM_TEXT,
  OpenBooksBodySchema,
  RecordSignoffBodySchema,
  TieOutDtoSchema,
} from './books.js';

const id = '11111111-1111-4111-8111-111111111111';

describe('books lifecycle contracts', () => {
  it('requires the exact open-books confirmation', () => {
    expect(
      OpenBooksBodySchema.safeParse({ expectedVersion: 1, confirmText: OPEN_BOOKS_CONFIRM_TEXT })
        .success,
    ).toBe(true);
    expect(
      OpenBooksBodySchema.safeParse({ expectedVersion: 1, confirmText: 'open the books' }).success,
    ).toBe(false);
  });

  it('refuses a blank exception reason', () => {
    expect(
      IgnoreExceptionBodySchema.safeParse({ expectedVersion: 1, reason: ' Close this ' }).success,
    ).toBe(true);
    expect(IgnoreExceptionBodySchema.safeParse({ expectedVersion: 1, reason: '   ' }).success).toBe(
      false,
    );
  });

  it('requires at least one covered record for a sign-off', () => {
    expect(
      RecordSignoffBodySchema.safeParse({
        area: 'chart',
        adviserName: 'A. Accountant',
        signedOn: '2026-12-14',
        documentId: id,
        covers: [{ table: 'gl_accounts', ids: [id] }],
      }).success,
    ).toBe(true);
    expect(
      RecordSignoffBodySchema.safeParse({
        area: 'chart',
        adviserName: 'A. Accountant',
        signedOn: '2026-12-14',
        documentId: id,
        covers: [],
      }).success,
    ).toBe(false);
  });

  it('accepts a registered tie-out and refuses T13', () => {
    const row = {
      key: 'T1',
      label: 'Coverage',
      left: '1.00',
      right: '1.00',
      difference: '0.00',
      explainedBy: null,
    };
    expect(TieOutDtoSchema.safeParse(row).success).toBe(true);
    expect(TieOutDtoSchema.safeParse({ ...row, key: 'T13' }).success).toBe(false);
  });
});
