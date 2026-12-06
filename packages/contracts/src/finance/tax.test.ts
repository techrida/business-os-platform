import { describe, expect, it } from 'vitest';

import {
  CreateWithholdingCodeBodySchema,
  TDS_REGISTERS,
  TdsRegisterQuerySchema,
  UpdateWithholdingCodeBodySchema,
  WITHHOLDING_APPLIES_TO,
} from '../index.js';

describe('withholding code and TDS register contracts (F20)', () => {
  it('parses a new withholding code and refuses a bad code, rate or end date', () => {
    const good = {
      code: 'TDS-RENT',
      name: 'TDS on rent',
      appliesTo: 'payable',
      rateBp: 1000,
      effectiveFrom: '2026-11-09',
    };
    expect(CreateWithholdingCodeBodySchema.safeParse(good).success).toBe(true);
    expect(CreateWithholdingCodeBodySchema.safeParse({ ...good, code: 'tds rent' }).success).toBe(
      false,
    );
    expect(CreateWithholdingCodeBodySchema.safeParse({ ...good, rateBp: 10001 }).success).toBe(
      false,
    );
    expect(CreateWithholdingCodeBodySchema.safeParse({ ...good, rateBp: 1.5 }).success).toBe(false);
    expect(
      CreateWithholdingCodeBodySchema.safeParse({ ...good, effectiveTo: '2026-11-09' }).success,
    ).toBe(false);
  });

  it('refuses an empty change and an unknown field', () => {
    expect(UpdateWithholdingCodeBodySchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(UpdateWithholdingCodeBodySchema.safeParse({ expectedVersion: 1, code: 'X' }).success).toBe(
      false,
    );
    expect(
      UpdateWithholdingCodeBodySchema.safeParse({ expectedVersion: 1, rateBp: 150 }).success,
    ).toBe(true);
  });

  it('refuses a register query whose end is before its start', () => {
    expect(TdsRegisterQuerySchema.safeParse({ from: '2026-11-10', to: '2026-11-09' }).success).toBe(
      false,
    );
    expect(
      TdsRegisterQuerySchema.safeParse({ from: '2026-11-01', to: '2026-11-30', export: '1' })
        .success,
    ).toBe(true);
    expect(
      TdsRegisterQuerySchema.safeParse({ from: '2026-11-01', to: '2026-11-30', export: 'yes' })
        .success,
    ).toBe(false);
  });

  it('pins the applies-to and register lists', () => {
    // The same values as packages/db/src/schema/ledger.ts WITHHOLDING_APPLIES_TO (contracts cannot import @bos/db).
    expect(WITHHOLDING_APPLIES_TO).toEqual(['receivable', 'payable', 'both']);
    expect(TDS_REGISTERS).toEqual(['deducted', 'withheld']);
  });
});
