import { describe, expect, it } from 'vitest';

import { bankFileCell, buildBankFile, type BankFileLine } from './bank-file';

const line = (over: Partial<BankFileLine> = {}): BankFileLine => ({
  payoutId: '11111111-1111-4111-8111-111111111111',
  payeeName: 'Himal Supplies',
  payeeBankLast4: '1234',
  amount: '400.00',
  currency: 'NPR',
  paidOn: '2026-12-06',
  reference: 'PAY-0042',
  ...over,
});

describe('bank file', () => {
  it('B1 the file has the header and one row per payment, CRLF, no BOM', () => {
    const file = buildBankFile({
      batchNumber: 'PB-2082/83-00001',
      exportCount: 1,
      formatConfirmed: true,
      lines: [
        line(),
        line({ payoutId: '22222222-2222-4222-8222-222222222222', amount: '600.00' }),
      ],
    });
    const text = file.bytes.toString('utf8');
    expect(text.startsWith('"Batch","Line",')).toBe(true);
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    expect(text.endsWith('\r\n')).toBe(true);
    const rows = text.slice(0, -2).split('\r\n');
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.includes('\n')).toBe(false);
  });

  it('B2 the label is the first line until the bank accepts the format', () => {
    const unconfirmed = buildBankFile({
      batchNumber: 'PB-2082/83-00001',
      exportCount: 1,
      formatConfirmed: false,
      lines: [line()],
    })
      .bytes.toString('utf8')
      .split('\r\n');
    expect(unconfirmed[0]).toBe('"Format not confirmed by the bank"');
    expect(unconfirmed[1]?.startsWith('"Batch","Line",')).toBe(true);

    const confirmed = buildBankFile({
      batchNumber: 'PB-2082/83-00001',
      exportCount: 1,
      formatConfirmed: true,
      lines: [line()],
    })
      .bytes.toString('utf8')
      .split('\r\n');
    expect(confirmed[0]?.startsWith('"Batch","Line",')).toBe(true);
  });

  it('B3 a payee name that looks like a formula is defused', () => {
    expect(bankFileCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    const text = buildBankFile({
      batchNumber: 'PB-2082/83-00001',
      exportCount: 1,
      formatConfirmed: true,
      lines: [line({ payeeName: '=HYPERLINK("x")' })],
    }).bytes.toString('utf8');
    expect(text).toContain('"\'=HYPERLINK(""x"")"');
  });

  it('B4 only four characters of an account', () => {
    expect(() =>
      buildBankFile({
        batchNumber: 'PB-2082/83-00001',
        exportCount: 1,
        formatConfirmed: true,
        lines: [line({ payeeBankLast4: '12345678' })],
      }),
    ).toThrow();
    const text = buildBankFile({
      batchNumber: 'PB-2082/83-00001',
      exportCount: 1,
      formatConfirmed: true,
      lines: [line({ payeeBankLast4: '1234', amount: '123.45' })],
    }).bytes.toString('utf8');
    const dataCells = text.split('\r\n')[1]!.split(',');
    expect(dataCells[3]).toBe('"1234"');
    for (const [index, cell] of dataCells.entries()) {
      if (index === 0 || index === 4 || index === 8) continue;
      expect(cell).not.toMatch(/\d{5,}/);
    }
  });

  it('B5 the file name names the batch and the export', () => {
    const file = buildBankFile({
      batchNumber: 'PB-2082/83-00001',
      exportCount: 2,
      formatConfirmed: true,
      lines: [line()],
    });
    expect(file.filename).toBe('PB-2082-83-00001-bank-file-2.csv');
    expect(file.declaredMime).toBe('text/csv');
  });

  it('B6 rows keep the order given and number from 1', () => {
    const text = buildBankFile({
      batchNumber: 'PB-2082/83-00001',
      exportCount: 1,
      formatConfirmed: true,
      lines: [
        line({ payeeName: 'First', reference: null }),
        line({ payeeName: 'Second', reference: 'REF-2' }),
        line({ payeeName: 'Third', reference: 'REF-3' }),
      ],
    }).bytes.toString('utf8');
    const rows = text.slice(0, -2).split('\r\n').slice(1);
    expect(rows.map((r) => r.split(',')[1])).toEqual(['"1"', '"2"', '"3"']);
    expect(rows.map((r) => r.split(',')[2])).toEqual(['"First"', '"Second"', '"Third"']);
    expect(rows[0]!.split(',')[7]).toBe('""');
  });
});
