// Contracts of payroll configuration (P7 F28; tests C1 to C5).
// Run with: pnpm --filter @bos/contracts exec vitest run src/payroll/config.test.ts
import { describe, expect, it } from 'vitest';

import {
  ComponentVersionInputSchema,
  CreatePayrollComponentBodySchema,
  PayrollTableBandSchema,
  SavePayrollTableBodySchema,
  TestCalculationBodySchema,
} from './config.js';

const component = {
  code: 'BASIC',
  name: 'Basic salary',
  kind: 'earning',
  calc: 'fixed',
  tags: ['taxable'],
  sort: 0,
  version: { effectiveFrom: '2026-01-01', params: {} },
} as const;

describe('payroll configuration contracts (F28)', () => {
  it('C1 component body: code, name, tags', () => {
    expect(CreatePayrollComponentBodySchema.safeParse(component).success).toBe(true);
    expect(
      CreatePayrollComponentBodySchema.safeParse({ ...component, code: 'basic' }).success,
    ).toBe(false);
    expect(
      CreatePayrollComponentBodySchema.safeParse({ ...component, code: `A${'B'.repeat(30)}` })
        .success,
    ).toBe(false);
    expect(
      CreatePayrollComponentBodySchema.safeParse({
        ...component,
        tags: Array.from({ length: 11 }, (_, i) => `tag${i}`),
      }).success,
    ).toBe(false);
  });

  it('C2 version input: parameter names and values', () => {
    const valid = ComponentVersionInputSchema.safeParse({
      effectiveFrom: '2026-01-01',
      params: { pct: '40' },
    });
    expect(valid.success).toBe(true);
    expect(
      ComponentVersionInputSchema.safeParse({ effectiveFrom: '2026-01-01', params: { Pct: '40' } })
        .success,
    ).toBe(false);
    expect(
      ComponentVersionInputSchema.safeParse({ effectiveFrom: '2026-01-01', params: { pct: '1e5' } })
        .success,
    ).toBe(false);
    expect(
      ComponentVersionInputSchema.safeParse({
        effectiveFrom: '2026-01-01',
        params: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`p${i}`, '1'])),
      }).success,
    ).toBe(false);
  });

  it('C3 band: rate and money', () => {
    const band = (rate: string) => ({
      from: '0.00',
      to: null,
      rate,
      fixed: '0.00',
    });
    expect(PayrollTableBandSchema.safeParse(band('12.5')).success).toBe(true);
    expect(PayrollTableBandSchema.safeParse(band('100')).success).toBe(true);
    expect(PayrollTableBandSchema.safeParse(band('12.12345')).success).toBe(false);
    expect(PayrollTableBandSchema.safeParse(band('-1')).success).toBe(false);
  });

  it('C4 table body: key, rows', () => {
    const row = { from: '0.00', to: null, rate: '1', fixed: '0.00' };
    const body = (key: string, rows: unknown[]) => ({
      key,
      effectiveFrom: '2026-01-01',
      dimension: {},
      rows,
    });
    expect(SavePayrollTableBodySchema.safeParse(body('income_tax', [row])).success).toBe(true);
    expect(SavePayrollTableBodySchema.safeParse(body('Income', [row])).success).toBe(false);
    expect(SavePayrollTableBodySchema.safeParse(body('income_tax', [])).success).toBe(false);
    expect(
      SavePayrollTableBodySchema.safeParse(body('income_tax', Array(21).fill(row))).success,
    ).toBe(false);
  });

  it('C5 test calculation: inputs and no structure yet', () => {
    const valid = {
      asOf: '2026-08-01',
      amounts: [],
      inputs: { present_days: '20' },
    };
    expect(TestCalculationBodySchema.safeParse(valid).success).toBe(true);
    expect(TestCalculationBodySchema.safeParse({ ...valid, inputs: { foo: '1' } }).success).toBe(
      false,
    );
    expect(
      TestCalculationBodySchema.safeParse({
        ...valid,
        structureId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(false);
  });
});
