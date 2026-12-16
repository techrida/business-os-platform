import { describe, expect, it } from 'vitest';

import {
  CreateWithholdingCodeBodySchema,
  FileTaxReturnBodySchema,
  RecordTaxPaymentBodySchema,
  TaxProofFileBodySchema,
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
    expect(
      UpdateWithholdingCodeBodySchema.safeParse({ expectedVersion: 1, code: 'X' }).success,
    ).toBe(false);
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

describe('tax return bodies', () => {
  const line = (kind: 'vat' | 'tds', period: string, amount: string) => ({
    kind,
    fiscalPeriodId: period,
    amount,
  });
  const valid = () => ({
    lines: [line('vat', '11111111-1111-4111-8111-111111111111', '100.00')],
    method: 'bank_transfer',
    fromBankAccountId: '22222222-2222-4222-8222-222222222222',
    paidOn: '2026-11-20',
  });

  it('C1 the payment body needs one account and one line per tax and month', () => {
    const base = valid();
    expect(
      RecordTaxPaymentBodySchema.safeParse({
        ...base,
        fromCashAccountId: base.fromBankAccountId,
      }).success,
    ).toBe(false);
    expect(RecordTaxPaymentBodySchema.safeParse({ ...base, lines: [] }).success).toBe(false);
    expect(
      RecordTaxPaymentBodySchema.safeParse({ ...base, fromBankAccountId: undefined }).success,
    ).toBe(false);
    expect(
      RecordTaxPaymentBodySchema.safeParse({
        ...base,
        lines: [base.lines[0], base.lines[0]],
      }).success,
    ).toBe(false);
    expect(
      RecordTaxPaymentBodySchema.safeParse({
        ...base,
        lines: [line('vat', base.lines[0]!.fiscalPeriodId, '0')],
      }).success,
    ).toBe(false);
    expect(RecordTaxPaymentBodySchema.safeParse(base).success).toBe(true);
  });

  it('C2 the proof body names a return only for a filing proof', () => {
    expect(
      TaxProofFileBodySchema.safeParse({
        ownerType: 'tax_return',
        filename: 'proof.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 10,
      }).success,
    ).toBe(false);
    expect(
      TaxProofFileBodySchema.safeParse({
        ownerType: 'tax_payment',
        taxReturnId: '11111111-1111-4111-8111-111111111111',
        filename: 'proof.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 10,
      }).success,
    ).toBe(false);
    expect(
      FileTaxReturnBodySchema.safeParse({
        expectedVersion: 1,
        filedOn: '2026-11-20',
        filingReference: '  ',
        proofDocumentId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);
  });
});
