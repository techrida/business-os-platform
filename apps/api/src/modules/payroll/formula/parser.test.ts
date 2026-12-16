// Unit tests of the payroll formula tokenizer and parser (P7 F28; tests P1 to P14). Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/formula/parser.test.ts
import { describe, expect, it } from 'vitest';

import { FormulaError, formulaNames, parseFormula } from './parser.js';

function formulaError(source: string): FormulaError {
  try {
    parseFormula(source);
  } catch (error) {
    if (error instanceof FormulaError) return error;
    throw error;
  }
  throw new Error(`Expected a FormulaError for ${JSON.stringify(source)}`);
}

describe('payroll formula parser (F28)', () => {
  it('P1 follows operator precedence', () => {
    expect(parseFormula('1 + 2 * 3')).toMatchObject({
      type: 'binary',
      op: '+',
      left: { type: 'number', value: '1' },
      right: {
        type: 'binary',
        op: '*',
        left: { type: 'number', value: '2' },
        right: { type: 'number', value: '3' },
      },
    });
    expect(parseFormula('(1 + 2) * 3')).toMatchObject({
      type: 'binary',
      op: '*',
      left: {
        type: 'binary',
        op: '+',
        left: { type: 'number', value: '1' },
        right: { type: 'number', value: '2' },
      },
      right: { type: 'number', value: '3' },
    });
  });

  it('P2 reads unary minus and brackets', () => {
    expect(parseFormula('-(BASIC - 10)')).toMatchObject({
      type: 'negate',
      arg: {
        type: 'binary',
        op: '-',
        left: { type: 'component', code: 'BASIC' },
        right: { type: 'number', value: '10' },
      },
    });
  });

  it('P3 reads every function', () => {
    expect(parseFormula('min(1, 2)')).toMatchObject({
      type: 'call',
      fn: 'min',
      args: [
        { type: 'number', value: '1' },
        { type: 'number', value: '2' },
      ],
    });
    expect(parseFormula('max(1, 2, 3)')).toMatchObject({
      type: 'call',
      fn: 'max',
      args: [{ type: 'number' }, { type: 'number' }, { type: 'number' }],
    });
    expect(parseFormula('round(1.5, 0)')).toMatchObject({
      type: 'call',
      fn: 'round',
      args: [
        { type: 'number', value: '1.5' },
        { type: 'number', value: '0' },
      ],
    });
    expect(parseFormula('if(BASIC > 1, 1, 0)')).toMatchObject({
      type: 'call',
      fn: 'if',
      args: [
        { type: 'compare', op: '>', left: { type: 'component', code: 'BASIC' } },
        { type: 'number', value: '1' },
        { type: 'number', value: '0' },
      ],
    });
    expect(parseFormula('prorate(1, 2, 3)')).toMatchObject({ type: 'call', fn: 'prorate' });
    expect(parseFormula('band(income_tax, 1)')).toMatchObject({
      type: 'band',
      key: 'income_tax',
      value: { type: 'number', value: '1' },
    });
  });

  it('P4 tells components from names', () => {
    expect(parseFormula('BASIC + rate')).toMatchObject({
      type: 'binary',
      op: '+',
      left: { type: 'component', code: 'BASIC' },
      right: { type: 'name', name: 'rate' },
    });
  });

  it('P5 refuses a mixed-case code', () => {
    const error = formulaError('Basic + 1');
    expect(error.position).toBe(0);
    expect(error.message).toBe('Component codes are upper case: Basic');
  });

  it('P6 refuses an unknown function', () => {
    for (const [source, name] of [
      ['sqrt(4)', 'sqrt'],
      ['eval(1)', 'eval'],
    ] as const) {
      const error = formulaError(source);
      expect(error.position).toBe(0);
      expect(error.message).toBe(`Unknown function ${name}`);
    }
  });

  it('P7 refuses odd characters', () => {
    for (const [source, position] of [
      ['BASIC ; 1', 6],
      ['BASIC + "x"', 8],
      ['BASIC × 2', 6],
    ] as const) {
      const error = formulaError(source);
      expect(error.position).toBe(position);
      expect(error.message.startsWith('Unexpected character')).toBe(true);
    }
  });

  it('P8 asks for == when = is written', () => {
    const error = formulaError('if(BASIC = 1, 1, 0)');
    expect(error.position).toBe(9);
    expect(error.message).toBe('Write == to compare');
  });

  it('P9 allows a comparison only as the first value of if', () => {
    const top = formulaError('BASIC > 1');
    expect(top.position).toBe(6);
    expect(top.message).toBe('A comparison can only be the first value of if(...)');
    const nested = formulaError('min(BASIC > 1, 2)');
    expect(nested.position).toBe(10);
    expect(nested.message).toBe('A comparison can only be the first value of if(...)');
  });

  it("P10 checks round's places", () => {
    for (const source of ['round(BASIC, 7)', 'round(BASIC, x)']) {
      expect(formulaError(source).message).toBe(
        'round needs a value and a number of decimal places from 0 to 6',
      );
    }
    expect(parseFormula('round(BASIC, 2)')).toMatchObject({ type: 'call', fn: 'round' });
  });

  it("P11 checks band's table key", () => {
    for (const source of ['band(BASIC, 1)', 'band(income_tax)']) {
      expect(formulaError(source).message).toBe(
        'band needs a table key and a value, for example band(income_tax, BASIC * 12)',
      );
    }
    expect(parseFormula('band(income_tax, BASIC * 12)')).toMatchObject({
      type: 'band',
      key: 'income_tax',
      value: { type: 'binary', op: '*' },
    });
  });

  it('P12 enforces the limits', () => {
    const long = formulaError('1'.repeat(2001));
    expect(long.position).toBe(2000);
    expect(long.message).toBe('The formula is longer than 2000 characters');

    const deep = formulaError(`${'('.repeat(26)}1${')'.repeat(26)}`);
    expect(deep.position).toBe(25);
    expect(deep.message).toBe('The formula is nested too deeply (at most 25 levels)');

    const many = formulaError(Array.from({ length: 201 }, () => '1').join('+'));
    expect(many.position).toBe(400);
    expect(many.message).toBe('The formula has too many parts (at most 400)');

    const big = formulaError('1234567890123456');
    expect(big.position).toBe(0);
    expect(big.message).toBe('Numbers have at most 15 digits before and 6 after the point');

    const name = formulaError('a'.repeat(41));
    expect(name.position).toBe(0);
    expect(name.message).toBe('Names have at most 40 characters');
  });

  it('P13 never crashes on hostile text', () => {
    const hostile = [
      '',
      ' ',
      ')',
      '(',
      '1 +',
      'BASIC BASIC',
      '1..2',
      '__proto__',
      'Function("x")',
      'BASIC\u0000',
      '\n\n',
      '('.repeat(1000),
    ];
    for (const source of hostile) {
      const started = performance.now();
      let thrown: unknown;
      try {
        parseFormula(source);
      } catch (error) {
        thrown = error;
      }
      const elapsed = performance.now() - started;
      expect(thrown, JSON.stringify(source)).toBeInstanceOf(FormulaError);
      if (!(thrown instanceof FormulaError)) continue;
      expect(thrown.position).toBeGreaterThanOrEqual(0);
      expect(thrown.position).toBeLessThanOrEqual(source.length);
      expect(elapsed).toBeLessThan(50);
    }
  });

  it('P14 lists names with their first position', () => {
    const tree = parseFormula('BASIC + BASIC * rate + band(t, 1)');
    const names = formulaNames(tree);
    expect(Object.fromEntries(names.components)).toEqual({ BASIC: 0 });
    expect(Object.fromEntries(names.names)).toEqual({ rate: 16 });
    expect(Object.fromEntries(names.tables)).toEqual({ t: 28 });
  });
});
