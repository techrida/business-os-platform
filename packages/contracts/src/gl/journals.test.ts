import { describe, expect, it } from 'vitest';

import {
  AccountLedgerExportBodySchema,
  AccountLedgerQuerySchema,
  JournalExportBodySchema,
  JournalListQuerySchema,
  TrialBalanceExportBodySchema,
  TrialBalanceQuerySchema,
} from './journals.js';

describe('F09 journal contracts', () => {
  it('keeps every read query strict and reserves exports for POST bodies', () => {
    expect(JournalListQuerySchema.safeParse({ export: '1' }).success).toBe(false);
    expect(
      AccountLedgerQuerySchema.safeParse({ from: '2026-01-01', to: '2026-12-31', export: '1' })
        .success,
    ).toBe(false);
    expect(TrialBalanceQuerySchema.safeParse({ asOf: '2026-12-31', export: '1' }).success).toBe(
      false,
    );
    expect(JournalExportBodySchema.safeParse({ from: '2026-01-01', unknown: true }).success).toBe(
      false,
    );
    expect(
      AccountLedgerExportBodySchema.safeParse({ from: '2026-01-01', to: '2026-12-31' }).success,
    ).toBe(true);
    expect(
      TrialBalanceExportBodySchema.safeParse({ periodId: '00000000-0000-4000-8000-000000000001' })
        .success,
    ).toBe(true);
  });

  it('rejects reversed ledger date ranges and mutually exclusive trial balance dates', () => {
    expect(
      AccountLedgerQuerySchema.safeParse({ from: '2026-12-31', to: '2026-01-01' }).success,
    ).toBe(false);
    expect(
      TrialBalanceQuerySchema.safeParse({
        asOf: '2026-12-31',
        periodId: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(false);
  });
});
