// Unit tests of the pure payroll configuration rules (P7 F28; tests R1 to R8). No database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/config/payroll-config.rules.test.ts
import type { PayrollTableBand } from '@bos/contracts';
import type { PayrollBandRow } from '@bos/db';
import { describe, expect, it } from 'vitest';

import { FormulaError } from '../formula/parser.js';
import { PayrollError } from './payroll-components.service.js';
import {
  assertFormulaFits,
  componentDto,
  findCycle,
  linkedFor,
  tableDto,
  validateBands,
  type FormulaFitArgs,
  type PayrollComponentRow,
  type PayrollComponentVersionRow,
  type PayrollTableRow,
} from './payroll-config.rules.js';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const ID3 = '33333333-3333-4333-8333-333333333333';
const TENANT = '44444444-4444-4444-8444-444444444444';
const ORG = '55555555-5555-4555-8555-555555555555';
const AT = new Date('2026-01-01T00:00:00.000Z');

const BANDS: PayrollBandRow[] = [
  { from: '0.00', to: '500000.00', rate: '1', fixed: '0.00' },
  { from: '500000.00', to: '700000.00', rate: '10', fixed: '5000.00' },
  { from: '700000.00', to: null, rate: '20', fixed: '25000.00' },
];

function fit(over: Partial<FormulaFitArgs> & Pick<FormulaFitArgs, 'calc'>): unknown {
  return assertFormulaFits({
    code: 'A',
    formula: undefined,
    params: {},
    knownCodes: new Set(),
    tableKeys: new Set(),
    ...over,
  });
}

function fitError(args: Partial<FormulaFitArgs> & Pick<FormulaFitArgs, 'calc'>): FormulaError {
  try {
    fit(args);
  } catch (error) {
    if (error instanceof FormulaError) return error;
    throw error;
  }
  throw new Error('Expected a FormulaError');
}

function bandError(rows: PayrollTableBand[]): { message: string; band?: string } {
  try {
    validateBands(rows);
  } catch (error) {
    expect(error).toBeInstanceOf(PayrollError);
    if (!(error instanceof PayrollError)) throw error;
    expect(error.code).toBe('payroll_table_invalid');
    const body = error.getResponse() as {
      message: string;
      details?: { band?: string };
    };
    return { message: body.message, ...(body.details?.band ? { band: body.details.band } : {}) };
  }
  throw new Error('Expected a PayrollError');
}

const bands = (overrides: Partial<PayrollTableBand>[] = []): PayrollTableBand[] =>
  BANDS.map((row, index) => ({ ...row, ...overrides[index] }));

describe('payroll configuration rules (F28)', () => {
  it('R1 says when the needed links exist', () => {
    const none = new Set<string>();
    const expense = new Set(['expense']);
    const liability = new Set(['liability']);
    const both = new Set(['expense', 'liability']);
    const row = (kind: Parameters<typeof linkedFor>[0]) =>
      [none, expense, liability, both].map((purposes) => linkedFor(kind, purposes));
    expect(row('earning')).toEqual([false, true, false, true]);
    expect(row('employer_contribution')).toEqual([false, false, false, true]);
    expect(row('deduction')).toEqual([false, false, true, true]);
    expect(row('recovery')).toEqual([true, true, true, true]);
  });

  it('R2 refuses a formula on a fixed or input component', () => {
    expect(fitError({ calc: 'fixed', formula: '1', code: 'A' }).message).toBe(
      'A fixed or input component has no formula',
    );
    expect(fitError({ calc: 'input', formula: undefined, params: { a: '1' } }).message).toBe(
      'A fixed or input component has no parameters',
    );
    expect(fit({ calc: 'fixed', formula: undefined })).toBeNull();
  });

  it('R3 refuses unknown, retired and own codes', () => {
    expect(fitError({ calc: 'formula', code: 'HRA', formula: 'HRA + 1' })).toMatchObject({
      position: 0,
      message: 'A component cannot use itself',
    });
    expect(
      fitError({
        calc: 'formula',
        code: 'A',
        formula: 'OLD * 2',
        knownCodes: new Set(['BASIC']),
      }),
    ).toMatchObject({ position: 0, message: 'Unknown component OLD' });
    expect(
      fitError({
        calc: 'formula',
        code: 'A',
        formula: 'BASIC + X',
        knownCodes: new Set(['BASIC']),
      }),
    ).toMatchObject({ position: 8, message: 'Unknown component X' });
  });

  it('R4 refuses unknown names and parameters that hide inputs or functions', () => {
    expect(
      fitError({
        calc: 'formula',
        code: 'HRA',
        formula: 'BASIC * pct',
        params: {},
        knownCodes: new Set(['BASIC']),
      }),
    ).toMatchObject({
      position: 8,
      message: 'Unknown name pct. Add it as a parameter or use a payroll input',
    });
    expect(fitError({ calc: 'formula', formula: '1', params: { present_days: '1' } }).message).toBe(
      'The parameter present_days has the name of a payroll input or function',
    );
    expect(fitError({ calc: 'formula', formula: '1', params: { round: '1' } }).message).toBe(
      'The parameter round has the name of a payroll input or function',
    );
  });

  it('R5 refuses a missing table and a table component without band', () => {
    expect(
      fitError({ calc: 'table', formula: 'band(tax, 1)', tableKeys: new Set() }),
    ).toMatchObject({ position: 5, message: 'No band table tax. Save the table first' });
    expect(fitError({ calc: 'table', formula: '1', tableKeys: new Set() }).message).toBe(
      'A table component uses band(...)',
    );
  });

  it('R6 finds cycles', () => {
    expect(
      findCycle(
        new Map([
          ['A', ['B']],
          ['B', []],
        ]),
      ),
    ).toBeNull();
    expect(
      findCycle(
        new Map([
          ['A', ['B']],
          ['B', ['A']],
        ]),
      ),
    ).toEqual(['A', 'B', 'A']);
    expect(
      findCycle(
        new Map([
          ['A', ['B']],
          ['B', ['C']],
          ['C', ['A']],
        ]),
      ),
    ).toEqual(['A', 'B', 'C', 'A']);
    expect(findCycle(new Map([['A', ['A']]]))).toEqual(['A', 'A']);
  });

  it('R7 validates bands', () => {
    expect(() => validateBands(bands())).not.toThrow();
    expect(bandError(bands([{}, { from: '600000.00' }]))).toEqual({
      band: '2',
      message: 'Band 2: it must start where band 1 ends (500000.00)',
    });
    expect(bandError(bands([{ to: null }, {}, {}]))).toEqual({
      band: '1',
      message: 'Band 1: only the last band has no upper limit',
    });
    expect(bandError(bands([{}, {}, { to: '900000.00' }]))).toEqual({
      band: '3',
      message: 'Band 3: the last band has no upper limit',
    });
    expect(bandError(bands([{ rate: '100.5' }]))).toEqual({
      band: '1',
      message: 'Band 1: the rate is at most 100 percent',
    });
    expect(bandError(bands([{ fixed: '-1.00' }]))).toEqual({
      band: '1',
      message: 'Band 1: the fixed amount is 0 or more',
    });
    expect(bandError(bands([{ from: '-1.00' }]))).toEqual({
      band: '1',
      message: 'Band 1: the first band starts at 0 or more',
    });
  });

  it('R8 maps rows to DTOs', () => {
    const component: PayrollComponentRow = {
      id: ID,
      tenantId: TENANT,
      organizationId: ORG,
      code: 'BASIC',
      name: 'Basic salary',
      kind: 'earning',
      calc: 'formula',
      tags: ['taxable'],
      sort: 10,
      status: 'active',
      retiredAt: null,
      version: 2,
      createdAt: AT,
      updatedAt: AT,
    };
    const older: PayrollComponentVersionRow = {
      id: ID2,
      tenantId: TENANT,
      organizationId: ORG,
      componentId: ID,
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-07-01',
      formula: 'BASIC * 1',
      params: { pct: '40' },
      isExample: true,
      signoffId: null,
      createdBy: ID3,
      createdAt: AT,
      updatedAt: AT,
    };
    const newer: PayrollComponentVersionRow = {
      ...older,
      id: ID3,
      effectiveFrom: '2026-07-01',
      effectiveTo: null,
      formula: 'BASIC * 2',
      isExample: false,
      signoffId: ID2,
    };
    const dto = componentDto(component, [older, newer], new Set(['expense']));
    expect(dto).toEqual({
      id: ID,
      code: 'BASIC',
      name: 'Basic salary',
      kind: 'earning',
      calc: 'formula',
      tags: ['taxable'],
      sort: 10,
      status: 'active',
      retiredAt: null,
      version: 2,
      createdAt: AT.toISOString(),
      updatedAt: AT.toISOString(),
      versions: [
        {
          id: ID3,
          componentId: ID,
          effectiveFrom: '2026-07-01',
          effectiveTo: null,
          formula: 'BASIC * 2',
          params: { pct: '40' },
          isExample: false,
          signoffId: ID2,
          createdBy: ID3,
          createdAt: AT.toISOString(),
          updatedAt: AT.toISOString(),
        },
        {
          id: ID2,
          componentId: ID,
          effectiveFrom: '2026-01-01',
          effectiveTo: '2026-07-01',
          formula: 'BASIC * 1',
          params: { pct: '40' },
          isExample: true,
          signoffId: null,
          createdBy: ID3,
          createdAt: AT.toISOString(),
          updatedAt: AT.toISOString(),
        },
      ],
      linked: true,
    });
    expect(dto).not.toHaveProperty('tenantId');
    expect(dto).not.toHaveProperty('organizationId');
    expect(dto.versions[0]).not.toHaveProperty('tenantId');
    expect(dto.versions[0]).not.toHaveProperty('organizationId');

    const table: PayrollTableRow = {
      id: ID,
      tenantId: TENANT,
      organizationId: ORG,
      key: 'income_tax',
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      dimension: {},
      rows: BANDS,
      isExample: true,
      signoffId: null,
      version: 1,
      createdAt: AT,
      updatedAt: AT,
    };
    const tableResult = tableDto(table);
    expect(tableResult).toEqual({
      id: ID,
      key: 'income_tax',
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      dimension: {},
      rows: BANDS,
      isExample: true,
      signoffId: null,
      version: 1,
      createdAt: AT.toISOString(),
      updatedAt: AT.toISOString(),
    });
    expect(tableResult).not.toHaveProperty('tenantId');
    expect(tableResult).not.toHaveProperty('organizationId');
  });
});
