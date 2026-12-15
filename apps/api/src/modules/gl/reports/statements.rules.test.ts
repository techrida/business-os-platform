import { describe, expect, it } from 'vitest';

import { matchesSelector, parseFormula, type StmtAccount } from './statements.rules';

const account = (overrides: Partial<StmtAccount> = {}): StmtAccount => ({
  id: 'account-1',
  code: '1500',
  name: 'Equipment',
  type: 'asset',
  isPostable: true,
  cashFlowTag: null,
  ...overrides,
});

describe('statement selectors and formulas', () => {
  it('matches every selector criterion and only postable accounts', () => {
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

  it('reads signed line terms and rejects unsupported formulas', () => {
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
