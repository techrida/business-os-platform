import { describe, expect, it } from 'vitest';

import {
  evaluateLayout,
  mappingProblems,
  matchesSelector,
  parseFormula,
  templateLines,
  validateLayout,
  type StmtAccount,
  type StmtLine,
} from './statements.rules';

const account = (overrides: Partial<StmtAccount> = {}): StmtAccount => ({
  id: 'account-1',
  code: '1500',
  name: 'Equipment',
  type: 'asset',
  isPostable: true,
  cashFlowTag: null,
  ...overrides,
});

const line = (
  lineNo: number,
  kind: StmtLine['kind'],
  selector: StmtLine['selector'],
  overrides: Partial<StmtLine> = {},
): StmtLine => ({
  lineNo,
  label: `Line ${lineNo}`,
  parentLineNo: null,
  kind,
  selector,
  sign: 1,
  ...overrides,
});

describe('statement selectors and formulas', () => {
  it('matchesSelector checks every given criterion', () => {
    expect(matchesSelector(account(), { types: ['asset'], codeFrom: '1000', codeTo: '1999' })).toBe(
      true,
    );
    expect(matchesSelector(account(), { types: ['asset'], codeFrom: '1600' })).toBe(false);
    expect(matchesSelector(account(), { codes: ['1000', '1500'] })).toBe(true);
    expect(matchesSelector(account({ cashFlowTag: null }), { cashFlowTag: 'operating' })).toBe(
      true,
    );
    expect(matchesSelector(account({ cashFlowTag: null }), { cashFlowTag: 'investing' })).toBe(
      false,
    );
    expect(matchesSelector(account({ isPostable: false }), { types: ['asset'] })).toBe(false);
    expect(matchesSelector(account(), {})).toBe(false);
  });

  it('parseFormula reads signed line terms', () => {
    expect(parseFormula('L1 - L2')).toEqual([
      { sign: 1, lineNo: 1 },
      { sign: -1, lineNo: 2 },
    ]);
    expect(parseFormula('-L3+L4')).toEqual([
      { sign: -1, lineNo: 3 },
      { sign: 1, lineNo: 4 },
    ]);
    expect(parseFormula('L1 * 2')).toBeNull();
    expect(parseFormula('L0')).toBeNull();
  });
});

describe('layout validation and account coverage', () => {
  it('validateLayout gives the first problem', () => {
    expect(
      validateLayout([line(1, 'accounts', { types: ['asset'] }), line(1, 'formula', {})]),
    ).toEqual({ lineNo: 1, problem: 'line number used twice' });
    expect(
      validateLayout([
        line(1, 'accounts', { types: ['asset'] }, { parentLineNo: 2 }),
        line(2, 'accounts', { types: ['asset'] }),
      ]),
    ).toEqual({ lineNo: 1, problem: 'parent must be an earlier line' });
    expect(validateLayout([line(1, 'accounts', {})])).toEqual({
      lineNo: 1,
      problem: 'an accounts line needs a selection',
    });
    expect(
      validateLayout([
        line(1, 'subtotal', { lines: [2] }),
        line(2, 'accounts', { types: ['asset'] }),
      ]),
    ).toEqual({ lineNo: 1, problem: 'a subtotal adds earlier lines only' });
    expect(validateLayout([line(1, 'formula', { formula: 'L2' })])).toEqual({
      lineNo: 1,
      problem: 'the formula can use earlier lines only',
    });
  });

  it('mappingProblems finds unmapped accounts', () => {
    const balanceSheet = [
      line(1, 'accounts', { types: ['asset'] }),
      line(2, 'accounts', { types: ['liability'] }),
    ];
    expect(
      mappingProblems('balance_sheet', balanceSheet, [
        account({ code: '1000', type: 'asset' }),
        account({ id: 'liability', code: '2000', type: 'liability' }),
        account({ id: 'equity', code: '3000', type: 'equity' }),
      ]),
    ).toEqual({ unmapped: ['3000'], duplicated: [] });
  });

  it('mappingProblems finds accounts on two lines and other types on a profit and loss', () => {
    expect(
      mappingProblems(
        'balance_sheet',
        [line(1, 'accounts', { types: ['asset'] }), line(2, 'accounts', { types: ['asset'] })],
        [account({ code: '1000' }), account({ id: 'equipment', code: '1500' })],
      ).duplicated,
    ).toEqual(['1000', '1500']);
    expect(
      mappingProblems(
        'profit_and_loss',
        [line(1, 'accounts', { codes: ['1000'] })],
        [account({ code: '1000' }), account({ id: 'sales', code: '4000', type: 'income' })],
      ).duplicated,
    ).toEqual(['1000']);
  });
});

describe('statement evaluation', () => {
  it('profit and loss template', () => {
    const accounts = [
      account({ id: 'sales', code: '4000', name: 'Sales', type: 'income' }),
      account({ id: 'rent', code: '5000', name: 'Rent', type: 'expense' }),
    ];
    const result = evaluateLayout(
      templateLines('profit_and_loss'),
      accounts,
      new Map([
        ['sales', '-1000.00'],
        ['rent', '400.00'],
      ]),
    );

    expect(result.map(({ label, amount }) => [label, amount])).toEqual([
      ['Income', '1000.00'],
      ['Expenses', '400.00'],
      ['Net profit', '600.00'],
    ]);
  });

  it('balance sheet template balances', () => {
    const accounts = [
      account({ id: 'cash', code: '1000', name: 'Cash', type: 'asset' }),
      account({ id: 'payables', code: '2000', name: 'Payables', type: 'liability' }),
      account({ id: 'capital', code: '3000', name: 'Capital', type: 'equity' }),
      account({ id: 'sales', code: '4000', name: 'Sales', type: 'income' }),
      account({ id: 'rent', code: '5000', name: 'Rent', type: 'expense' }),
    ];
    const result = evaluateLayout(
      templateLines('balance_sheet'),
      accounts,
      new Map([
        ['cash', '1600.00'],
        ['payables', '-500.00'],
        ['capital', '-500.00'],
        ['sales', '-1000.00'],
        ['rent', '400.00'],
      ]),
    );

    expect(result.map(({ label, amount }) => [label, amount])).toEqual([
      ['Assets', '1600.00'],
      ['Liabilities', '500.00'],
      ['Equity', '500.00'],
      ['Profit not yet closed', '600.00'],
      ['Total liabilities and equity', '1600.00'],
    ]);
  });

  it('depth counts ancestors', () => {
    const result = evaluateLayout(
      [
        line(1, 'accounts', { types: ['asset'] }),
        line(2, 'accounts', { types: ['asset'] }, { parentLineNo: 1 }),
        line(3, 'accounts', { types: ['asset'] }, { parentLineNo: 2 }),
      ],
      [account()],
      new Map(),
    );

    expect(result.map(({ depth }) => depth)).toEqual([0, 1, 2]);
  });

  it('accounts with zero amounts stay out of the drill list', () => {
    const result = evaluateLayout(
      templateLines('profit_and_loss'),
      [
        account({ id: 'sales', code: '4000', name: 'Sales', type: 'income' }),
        account({ id: 'other-income', code: '4100', name: 'Other income', type: 'income' }),
      ],
      new Map([['sales', '-500.00']]),
    );

    expect(result[0]).toMatchObject({
      amount: '500.00',
      accounts: [{ id: 'sales', code: '4000', name: 'Sales', amount: '500.00' }],
    });
  });

  it('cash flow template is empty in this unit', () => {
    expect(templateLines('cash_flow')).toEqual([]);
  });
});
