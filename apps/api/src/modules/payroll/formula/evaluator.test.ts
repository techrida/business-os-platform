// Unit tests of the payroll formula evaluator (P7 F28; tests P15 to P24). Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/formula/evaluator.test.ts
import { readFileSync } from 'node:fs';

import type { PayrollBandRow } from '@bos/db';
import { Dec } from '@bos/locale';
import { describe, expect, it } from 'vitest';

import {
  FormulaError,
  bandAmount,
  calculateComponents,
  evaluateFormula,
  type CalcComponent,
  type CalcInput,
  type FormulaEnv,
} from './evaluator.js';
import { parseFormula } from './parser.js';

const INCOME_TAX_ROWS: PayrollBandRow[] = [
  { from: '0.00', to: '500000.00', rate: '1', fixed: '0.00' },
  { from: '500000.00', to: '700000.00', rate: '10', fixed: '5000.00' },
  { from: '700000.00', to: null, rate: '20', fixed: '25000.00' },
];

const env = (values: {
  components?: Record<string, string>;
  names?: Record<string, string>;
  bands?: Record<string, string>;
}): FormulaEnv => ({
  component: (code) => new Dec(values.components?.[code] ?? '0'),
  name: (name) => new Dec(values.names?.[name] ?? '0'),
  band: (key) => new Dec(values.bands?.[key] ?? '0'),
});

function evalText(source: string, environment: FormulaEnv = env({})): string {
  return evaluateFormula(parseFormula(source), environment).toString();
}

function formulaError(run: () => unknown): FormulaError {
  try {
    run();
  } catch (error) {
    if (error instanceof FormulaError) return error;
    throw error;
  }
  throw new Error('Expected a FormulaError');
}

let seq = 0;
function component(
  code: string,
  calc: CalcComponent['calc'],
  formula: string | null,
  options: {
    kind?: CalcComponent['kind'];
    params?: Record<string, string>;
    isExample?: boolean;
  } = {},
): CalcComponent {
  seq += 1;
  const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  return {
    id,
    code,
    kind: options.kind ?? 'earning',
    calc,
    version: {
      id: `10000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
      formula,
      params: options.params ?? {},
      isExample: options.isExample ?? true,
    },
  };
}

function input(components: readonly CalcComponent[], over: Partial<CalcInput> = {}): CalcInput {
  return {
    components,
    tables: [],
    amounts: new Map(),
    inputs: {},
    dimension: {},
    ...over,
  };
}

describe('payroll formula evaluator (F28)', () => {
  it('P15 computes with exact decimals and rounds half up', () => {
    expect(evalText('if(0.1 + 0.2 == 0.3, 1, 0)')).toBe('1');
    expect(evalText('round(10 / 3, 2)')).toBe('3.33');
    expect(evalText('round(2.345, 2)')).toBe('2.35');
    expect(evalText('round(-2.345, 2)')).toBe('-2.35');
  });

  it('P16 evaluates only the chosen branch of if', () => {
    expect(
      evalText(
        'if(BASIC > 50000, 1 / 0, 5)',
        env({ components: { BASIC: '10000' }, names: { rate: '1' } }),
      ),
    ).toBe('5');
    expect(evalText('min(3, 1, 2)')).toBe('1');
    expect(evalText('max(3, 1, 2)')).toBe('3');
  });

  it('P17 reports division by zero at the operator', () => {
    const error = formulaError(() =>
      evaluateFormula(
        parseFormula('BASIC / (rate - rate)'),
        env({ components: { BASIC: '100' }, names: { rate: '5' } }),
      ),
    );
    expect(error.position).toBe(6);
    expect(error.message).toBe('Division by zero');
  });

  it('P18 prorates', () => {
    expect(evalText('prorate(30000, 20, 30)')).toBe('20000');
    const error = formulaError(() =>
      evaluateFormula(parseFormula('prorate(30000, 20, 0)'), env({})),
    );
    expect(error.message).toBe('prorate: the days in the period are zero');
  });

  it('P19 reads a band table', () => {
    const values: [string, string][] = [
      ['-1', '0'],
      ['0', '0'],
      ['499999.99', '4999.9999'],
      ['500000', '5000'],
      ['840000', '53000'],
    ];
    for (const [value, expected] of values) {
      expect(bandAmount(INCOME_TAX_ROWS, new Dec(value)).toString(), value).toBe(expected);
    }
  });

  it('P20 calculates the worked example', () => {
    const basic = component('BASIC', 'fixed', null);
    const hra = component('HRA', 'formula', 'round(BASIC * pct / 100, 2)', {
      params: { pct: '40' },
    });
    const lunch = component('LUNCH', 'formula', 'prorate(3000, present_days, period_days)');
    const ssfEe = component('SSF_EE', 'formula', 'BASIC * 11 / 100', { kind: 'deduction' });
    const ssfEr = component('SSF_ER', 'formula', 'BASIC * 20 / 100', {
      kind: 'employer_contribution',
    });
    const tax = component('TAX', 'table', 'round(band(income_tax, (BASIC + HRA) * 12) / 12, 2)', {
      kind: 'deduction',
    });
    const result = calculateComponents({
      components: [basic, hra, lunch, ssfEe, ssfEr, tax],
      tables: [{ key: 'income_tax', dimension: {}, rows: INCOME_TAX_ROWS, isExample: true }],
      amounts: new Map([[basic.id, new Dec('50000.00')]]),
      inputs: { present_days: '20', period_days: '30' },
      dimension: {},
    });
    expect(result.lines.map((line) => line.componentId)).toEqual([
      basic.id,
      hra.id,
      lunch.id,
      ssfEe.id,
      ssfEr.id,
      tax.id,
    ]);
    expect(
      result.lines.map((line) => ({
        code: line.code,
        kind: line.kind,
        amount: line.amount.toFixed(2),
        inputs: line.inputs,
      })),
    ).toEqual([
      { code: 'BASIC', kind: 'earning', amount: '50000.00', inputs: {} },
      { code: 'HRA', kind: 'earning', amount: '20000.00', inputs: { pct: '40' } },
      {
        code: 'LUNCH',
        kind: 'earning',
        amount: '2000.00',
        inputs: { present_days: '20', period_days: '30' },
      },
      { code: 'SSF_EE', kind: 'deduction', amount: '5500.00', inputs: {} },
      { code: 'SSF_ER', kind: 'employer_contribution', amount: '10000.00', inputs: {} },
      { code: 'TAX', kind: 'deduction', amount: '4416.67', inputs: {} },
    ]);
    expect(result.gross.toFixed(2)).toBe('72000.00');
    expect(result.deductions.toFixed(2)).toBe('9916.67');
    expect(result.net.toFixed(2)).toBe('62083.33');
    expect(result.usesExample).toBe(true);
  });

  it('P21 refuses a cycle', () => {
    const a = component('A', 'formula', 'B + 1');
    const b = component('B', 'formula', 'A + 1');
    const error = formulaError(() => calculateComponents(input([a, b])));
    expect(error.message).toBe('Formula cycle: A -> B -> A');
    expect(error.componentCode).toBe('A');
  });

  it('P22 refuses a negative line, counts a missing input as 0, picks the most specific table', () => {
    const basic = component('BASIC', 'fixed', null);
    const negative = component('X', 'formula', 'BASIC - 100000');
    const negativeError = formulaError(() =>
      calculateComponents(
        input([basic, negative], {
          amounts: new Map([[basic.id, new Dec('50000')]]),
        }),
      ),
    );
    expect(negativeError.message).toBe('X is below zero');

    const noInput = component('L', 'formula', 'present_days * 1');
    const zero = calculateComponents(input([noInput]));
    expect(zero.lines[0]?.amount.toFixed(2)).toBe('0.00');
    expect(zero.lines[0]?.inputs).toEqual({ present_days: '0' });

    const tableComponent = component('T', 'table', 'band(t, 100)');
    const chosen = calculateComponents(
      input([tableComponent], {
        tables: [
          {
            key: 't',
            dimension: {},
            rows: [{ from: '0.00', to: null, rate: '10', fixed: '0.00' }],
            isExample: true,
          },
          {
            key: 't',
            dimension: { marital: 'married' },
            rows: [{ from: '0.00', to: null, rate: '20', fixed: '0.00' }],
            isExample: true,
          },
        ],
        dimension: { marital: 'married' },
      }),
    );
    expect(chosen.lines[0]?.amount.toFixed(2)).toBe('20.00');

    const ambiguous = formulaError(() =>
      calculateComponents(
        input([tableComponent], {
          tables: [
            {
              key: 't',
              dimension: { a: '1' },
              rows: [{ from: '0.00', to: null, rate: '10', fixed: '0.00' }],
              isExample: true,
            },
            {
              key: 't',
              dimension: { b: '1' },
              rows: [{ from: '0.00', to: null, rate: '20', fixed: '0.00' }],
              isExample: true,
            },
          ],
          dimension: { a: '1', b: '1' },
        }),
      ),
    );
    expect(ambiguous.message).toBe('Two band tables t match; give them different dimensions');
  });

  it('P23 treats object property names as unknown names', () => {
    for (const [formula, name] of [
      ['constructor + 1', 'constructor'],
      ['to_string + 1', 'to_string'],
    ] as const) {
      const row = component('C', 'formula', formula);
      const error = formulaError(() => calculateComponents(input([row])));
      expect(error.message).toBe(`Unknown name ${name}`);
    }
  });

  it('P24 contains no eval', () => {
    for (const file of ['tokens.ts', 'parser.ts', 'evaluator.ts']) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      expect(text, file).not.toMatch(/\beval\s*\(|new\s+Function|\bFunction\s*\(/);
    }
  });
});
