import { describe, expect, it } from 'vitest';

import {
  balanceProblem,
  neutraliseCell,
  parseStatement,
  parseStatementAmount,
  parseStatementDate,
  type StatementProfile,
} from './statement-parser';

const twoColumnsNoBalance: StatementProfile = {
  columnMap: { txnDate: 0, description: 1, debit: 2, credit: 3 },
  dateFormat: 'DD/MM/YYYY',
  amountStyle: 'two_columns',
  headerRows: 1,
};

const twoColumnsWithBalance: StatementProfile = {
  ...twoColumnsNoBalance,
  columnMap: { txnDate: 0, description: 1, debit: 2, credit: 3, balance: 4 },
};

const signed: StatementProfile = {
  columnMap: { txnDate: 0, description: 1, amount: 2 },
  dateFormat: 'DD/MM/YYYY',
  amountStyle: 'signed',
  headerRows: 1,
};

describe('statement parser', () => {
  it('P1 reads the four date formats and refuses impossible dates', () => {
    expect(parseStatementDate('03/11/2026', 'DD/MM/YYYY')).toBe('2026-11-03');
    expect(parseStatementDate('03/11/2026', 'MM/DD/YYYY')).toBe('2026-03-11');
    expect(parseStatementDate('03-Nov-2026', 'DD-MMM-YYYY')).toBe('2026-11-03');
    expect(parseStatementDate('2026-11-03', 'YYYY-MM-DD')).toBe('2026-11-03');
    expect(parseStatementDate('31/02/2026', 'DD/MM/YYYY')).toBeNull();
    expect(parseStatementDate('29/02/2026', 'DD/MM/YYYY')).toBeNull();
    expect(parseStatementDate('2026-02-30', 'YYYY-MM-DD')).toBeNull();
  });

  it('P2 reads amounts without float maths', () => {
    expect(parseStatementAmount('1,234.50')).toBe('1234.50');
    expect(parseStatementAmount('(12.00)')).toBe('-12.00');
    expect(parseStatementAmount('')).toBe('0.00');
    expect(parseStatementAmount('12.345')).toBeNull();
    expect(parseStatementAmount('1e3')).toBeNull();
    expect(parseStatementAmount('12.00 DR')).toBeNull();
  });

  it('P3 neutralises formula-like cells', () => {
    expect(neutraliseCell('=1+1')).toBe("'=1+1");
    expect(neutraliseCell('+9')).toBe("'+9");
    expect(neutraliseCell('-x')).toBe("'-x");
    expect(neutraliseCell('@a')).toBe("'@a");
    expect(neutraliseCell('ATM')).toBe('ATM');
  });

  it('P4 identical lines of one day get different hashes by order; the same file gives the same hashes', () => {
    const csv = [
      'Date,Description,Money out,Money in',
      '03/11/2026,ATM withdrawal,100.00,0.00',
      '03/11/2026,ATM withdrawal,100.00,0.00',
    ].join('\n');
    const first = parseStatement(csv, twoColumnsNoBalance);
    const second = parseStatement(csv, twoColumnsNoBalance);
    expect(first.rows).toHaveLength(2);
    expect(first.rows.every((row) => row.status === 'new')).toBe(true);
    expect(first.rows[0]?.dedupeHash).not.toBe(first.rows[1]?.dedupeHash);
    expect(second.rows).toEqual(first.rows);
  });

  it('P5 signed amounts split into money out and money in', () => {
    const csv = [
      'Date,Description,Amount',
      '01/11/2026,ATM withdrawal,-500.00',
      '02/11/2026,Deposit,700.00',
    ].join('\n');
    const parsed = parseStatement(csv, signed);
    expect(parsed.rows[0]).toMatchObject({ debit: '500.00', credit: '0.00', status: 'new' });
    expect(parsed.rows[1]).toMatchObject({ debit: '0.00', credit: '700.00', status: 'new' });

    const both = parseStatement(
      [
        'Date,Description,Money out,Money in',
        '03/11/2026,Valid line,10.00,0.00',
        '04/11/2026,Both sides,100.00,50.00',
      ].join('\n'),
      twoColumnsNoBalance,
    );
    expect(both.rows[1]).toMatchObject({ status: 'error' });
    expect(both.rows[1]?.errors).toContain('Line 3: a line is money out or money in, not both');
  });

  it('P6 balances: newest-first files and gaps', () => {
    const newestFirst = [
      'Date,Description,Money out,Money in,Balance',
      '03/11/2026,Charge,50.00,0.00,1050.00',
      '02/11/2026,Deposit,0.00,200.00,1100.00',
      '01/11/2026,Opening,100.00,0.00,900.00',
    ].join('\n');
    const parsed = parseStatement(newestFirst, twoColumnsWithBalance);
    expect(parsed.fromDate).toBe('2026-11-01');
    expect(parsed.toDate).toBe('2026-11-03');
    expect(parsed.openingBalance).toBe('1000.00');
    expect(parsed.closingBalance).toBe('1050.00');
    expect(parsed.rows.map((row) => row.txnDate)).toEqual([
      '2026-11-03',
      '2026-11-02',
      '2026-11-01',
    ]);
    expect(balanceProblem(parsed.rows, parsed.openingBalance, parsed.closingBalance)).toBeNull();

    const gapFile = [
      'Date,Description,Money out,Money in,Balance',
      '03/11/2026,Charge,50.00,0.00,1090.00',
      '02/11/2026,Deposit,0.00,200.00,1100.00',
      '01/11/2026,Opening,100.00,0.00,900.00',
    ].join('\n');
    const gap = parseStatement(gapFile, twoColumnsWithBalance);
    expect(balanceProblem(gap.rows, gap.openingBalance, gap.closingBalance)).toEqual({ line: 2 });

    const noBalance = [
      'Date,Description,Money out,Money in',
      '01/11/2026,A,100.00,0.00',
      '02/11/2026,B,0.00,200.00',
      '03/11/2026,C,50.00,0.00',
    ].join('\n');
    const total = parseStatement(noBalance, twoColumnsNoBalance);
    expect(total.openingBalance).toBeNull();
    expect(total.closingBalance).toBeNull();
    expect(balanceProblem(total.rows, '1000.00', '1050.00')).toBeNull();
    expect(balanceProblem(total.rows, '1000.00', '999.00')).toEqual({
      expected: '999.00',
      actual: '1050.00',
    });
  });
});
