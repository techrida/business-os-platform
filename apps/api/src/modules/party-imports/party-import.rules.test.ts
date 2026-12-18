import { PARTY_IMPORT_COLUMNS, PARTY_IMPORT_EXAMPLE, parsePhonesCell } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildRows,
  checkLine,
  clip,
  countStatuses,
  identityKey,
  parseCsv,
  PartyImportFileError,
  readPartyCsv,
  startsLikeFormula,
} from './party-import.rules';

const masterRow = (over: Partial<Record<string, string>> = {}) => ({
  party_type: 'customer',
  legal_name: 'Himal Traders',
  website: '',
  pan_vat_no: '123456789',
  industry: '',
  kind: '',
  vat_registered: '',
  address_line: 'Thapathali 12',
  address_city: 'Kathmandu',
  country: 'NP',
  default_currency: 'NPR',
  contact_name: '',
  contact_title: '',
  contact_emails: 'ACCOUNTS@Example.com',
  contact_phones: '',
  contact_phone_labels: '',
  contact_country: '',
  contact_is_primary: '',
  ...over,
});

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, commas, line breaks, CRLF and a BOM', () => {
    const text = '﻿a,b,c\r\n"x, y","say ""hi""","two\nlines"\r\n1,2,3\n';
    expect(parseCsv(text)).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'two\nlines'],
      ['1', '2', '3'],
    ]);
  });

  it('skips blank lines, keeps trailing empty fields and refuses bad quotes', () => {
    expect(parseCsv('a,b\n\n1,\n')).toEqual([
      ['a', 'b'],
      ['1', ''],
    ]);
    expect(() => parseCsv('a,b\n"open,1\n')).toThrow(PartyImportFileError);
    expect(() => parseCsv('a,b\nab"c,1\n')).toThrow(PartyImportFileError);
  });
});

describe('readPartyCsv (master schema)', () => {
  it('reads columns in any order with the master header', () => {
    const read = readPartyCsv(
      'party_type,legal_name,country,contact_emails\nvendor,Acme,NP,a@b.co\n',
    );
    expect(read.records[0]).toMatchObject({
      line: 2,
      cells: { party_type: 'vendor', legal_name: 'Acme', country: 'NP', contact_emails: 'a@b.co' },
    });
  });

  it('accepts legacy aliases pan, address_country, contact_email and contact_phone', () => {
    const read = readPartyCsv(
      'party_type,legal_name,pan,address_country,contact_email,contact_phone\nvendor,Acme,123456789,NP,a@b.co,+977 9812345678\n',
    );
    expect(read.records[0]?.cells).toMatchObject({
      pan_vat_no: '123456789',
      country: 'NP',
      contact_emails: 'a@b.co',
      contact_phones: '+977 9812345678',
    });
    expect(() => readPartyCsv('party_type,legal_name,pan,pan_vat_no\nvendor,A,1,2\n')).toThrow(
      /appears twice/,
    );
  });

  it('refuses unknown columns, missing party_type/legal_name, bad shapes and control characters', () => {
    expect(() => readPartyCsv('party_type,legal_name,whatever\nu,A,B\n')).toThrow(/Unknown column/);
    expect(() => readPartyCsv('legal_name\nA\n')).toThrow(/"party_type" is missing/);
    expect(() => readPartyCsv('party_type\ncustomer\n')).toThrow(/"legal_name" is missing/);
    expect(() => readPartyCsv('party_type,legal_name\ncustomer,A\n')).not.toThrow();
    expect(() => readPartyCsv('party_type,legal_name,party_type\nc,A,c\n')).toThrow(/twice/);
    expect(() => readPartyCsv(`${PARTY_IMPORT_COLUMNS.join(',')}\n`)).toThrow(/no rows/);
    expect(() => readPartyCsv('')).toThrow(/empty/);
    const many =
      'party_type,legal_name\n' +
      Array.from({ length: 2001 }, (_, i) => `customer,V${i}`).join('\n');
    expect(() => readPartyCsv(many)).toThrow(/more than 2000/);
    expect(() => readPartyCsv('party_type,legal_name\ncustomer,A,B\n')).toThrow(/more fields/);
    expect(() => readPartyCsv('party_type,legal_name\ncustomer,Acme\u0000Co\n')).toThrow(
      /control characters/,
    );
    expect(() => readPartyCsv('party_type,legal_name\ncustomer,Acme\tCo\n')).not.toThrow();
    expect(() => readPartyCsv('party_type,legal_name\ncustomer,"never closed\n')).toThrow(
      PartyImportFileError,
    );
  });
});

describe('checkLine (master schema)', () => {
  it('needs only party_type and legal_name; defaults country and contact_country to NP', () => {
    const only = checkLine({ party_type: 'customer', legal_name: 'Only Name' });
    expect(only.issues).toEqual([]);
    expect(only.values).toMatchObject({
      party_type: 'customer',
      legal_name: 'Only Name',
      website: '',
      pan_vat_no: '',
      industry: '',
      kind: '',
      vat_registered: '',
      address_line: '',
      address_city: '',
      country: 'NP',
      default_currency: '',
      contact_name: '',
      contact_title: '',
      contact_emails: '',
      contact_phones: '',
      contact_phone_labels: '',
      contact_country: 'NP',
      contact_is_primary: '',
    });
  });

  it('requires a valid party_type and legal_name', () => {
    expect(checkLine(masterRow({ party_type: '' })).issues.map((i) => i.column)).toEqual([
      'party_type',
    ]);
    expect(checkLine(masterRow({ party_type: 'partner' })).issues.map((i) => i.column)).toEqual([
      'party_type',
    ]);
    expect(checkLine(masterRow({ legal_name: '' })).issues.map((i) => i.column)).toEqual([
      'legal_name',
    ]);
    expect(checkLine(masterRow({ legal_name: '!!!' })).issues.map((i) => i.column)).toEqual([
      'legal_name',
    ]);
  });

  it('normalises a customer row: PAN upper-case, email lower-case, currency, website, contact name fallback', () => {
    const checked = checkLine(
      masterRow({
        pan_vat_no: 'ab-12345',
        country: 'IN',
        default_currency: 'inr',
        website: 'Example.com/about',
        contact_emails: 'ONE@Example.com; two@example.com',
        contact_title: 'Manager',
      }),
    );
    expect(checked.issues).toEqual([]);
    expect(checked.values).toMatchObject({
      party_type: 'customer',
      pan_vat_no: 'AB-12345',
      country: 'IN',
      contact_country: 'IN',
      default_currency: 'INR',
      website: 'https://example.com/about',
      contact_emails: 'one@example.com;two@example.com',
      contact_title: 'Manager',
      contact_name: 'Himal Traders',
    });
  });

  it('refuses vendor-only columns on a customer and industry on a vendor, clearly on the cell', () => {
    expect(
      checkLine(masterRow({ kind: 'company', vat_registered: 'yes' })).issues.map((i) => i.column),
    ).toEqual(['kind', 'vat_registered']);
    expect(
      checkLine(masterRow({ party_type: 'vendor', industry: 'Retail' })).issues.map(
        (i) => i.column,
      ),
    ).toEqual(['industry']);
  });

  it('reads vendor kind and vat_registered with defaults and refuses invalid values', () => {
    const defaults = checkLine(
      masterRow({ party_type: 'vendor', industry: '', kind: '', vat_registered: '' }),
    );
    expect(defaults.issues).toEqual([]);
    expect(defaults.values).toMatchObject({
      party_type: 'vendor',
      kind: 'company',
      vat_registered: 'no',
      industry: '',
    });
    const proprietor = checkLine(
      masterRow({ party_type: 'vendor', kind: 'sole_proprietor', vat_registered: 'TRUE' }),
    );
    expect(proprietor.issues).toEqual([]);
    expect(proprietor.values).toMatchObject({ kind: 'sole_proprietor', vat_registered: 'yes' });
    const individual = checkLine(masterRow({ party_type: 'vendor', kind: 'individual' }));
    expect(individual.issues).toEqual([]);
    expect(individual.values?.kind).toBe('individual');
    expect(
      checkLine(masterRow({ party_type: 'vendor', kind: 'martian' })).issues.map((i) => i.column),
    ).toEqual(['kind']);
    expect(
      checkLine(masterRow({ party_type: 'vendor', vat_registered: 'maybe' })).issues.map(
        (i) => i.column,
      ),
    ).toEqual(['vat_registered']);
    expect(
      checkLine(masterRow({ party_type: 'vendor', kind: 'foreign', country: 'NP' })).issues.map(
        (i) => i.column,
      ),
    ).toEqual(['country']);
    expect(
      checkLine(masterRow({ party_type: 'vendor', kind: 'company', country: 'IN' })).issues.map(
        (i) => i.column,
      ),
    ).toEqual(['country']);
  });

  it('validates the shared PAN/VAT column for every party type: Nepal 9 digits, foreign loose, same wording', () => {
    for (const party_type of ['customer', 'vendor'] as const) {
      const short = checkLine(masterRow({ party_type, pan_vat_no: '12345', country: 'NP' }));
      expect(short.issues.map((i) => i.column)).toEqual(['pan_vat_no']);
      expect(short.issues[0]!.message).toBe(
        'a PAN/VAT number for a party in Nepal must be exactly 9 digits',
      );
      expect(
        checkLine(masterRow({ party_type, pan_vat_no: '123456789', country: 'NP' })).issues,
      ).toEqual([]);
      expect(
        checkLine(
          masterRow({
            party_type,
            kind: party_type === 'vendor' ? 'foreign' : '',
            pan_vat_no: 'EIN-12345',
            country: 'US',
          }),
        ).issues,
      ).toEqual([]);
      expect(
        checkLine(masterRow({ party_type, pan_vat_no: '-----', country: 'NP' })).issues.map(
          (i) => i.column,
        ),
      ).toEqual(['pan_vat_no']);
      expect(checkLine(masterRow({ party_type, pan_vat_no: '', country: 'NP' })).issues).toEqual(
        [],
      );
    }
  });

  it('lists every problem on its column: bad email, phone, labels, website, currency, address half', () => {
    const columns = (over: Record<string, string>) =>
      checkLine(masterRow(over)).issues.map((i) => i.column);
    expect(columns({ contact_emails: 'bad' })).toEqual(['contact_emails']);
    expect(columns({ contact_phones: 'call me' })).toEqual(['contact_phones']);
    expect(columns({ contact_phone_labels: 'mobile' })).toEqual(['contact_phone_labels']);
    expect(columns({ contact_phones: '+977 9812345678', contact_phone_labels: 'pager' })).toEqual([
      'contact_phone_labels',
    ]);
    expect(columns({ website: '=HYPERLINK("x")' })).toEqual(['website']);
    expect(columns({ default_currency: 'EUR' })).toEqual(['default_currency']);
    expect(columns({ address_city: '' })).toEqual(['address_city']);
    expect(columns({ address_line: '' })).toEqual(['address_line']);
    expect(columns({ contact_is_primary: 'maybe' })).toEqual(['contact_is_primary']);
    expect(
      columns({ pan_vat_no: 'ABC', contact_emails: 'bad', default_currency: 'EUR' }).sort(),
    ).toEqual(['pan_vat_no', 'contact_emails', 'default_currency'].sort());
  });

  it('keeps the formula guard on free-text cells and not on phones/emails', () => {
    for (const evil of ['=HYPERLINK("http://x")', '+cmd|calc', '-2+3', '@SUM(A1)', '\tx']) {
      const checked = checkLine(masterRow({ legal_name: evil }));
      expect(
        checked.issues.some((i) => i.column === 'legal_name'),
        evil,
      ).toBe(true);
    }
    expect(
      checkLine(masterRow({ address_line: '=HYPERLINK("x")' })).issues.map((i) => i.column),
    ).toEqual(['address_line']);
    expect(checkLine(masterRow({ contact_phones: '+9779812345678' })).issues).toEqual([]);
    expect(startsLikeFormula('Himal')).toBe(false);
  });

  it('keeps phone parsing and labels consistent', () => {
    const checked = checkLine(
      masterRow({
        contact_phones: '+977 9812345678; +1 4155552671',
        contact_phone_labels: 'mobile; Work',
        contact_country: '',
      }),
    );
    expect(checked.issues).toEqual([]);
    expect(checked.values?.contact_phones).toBe('+9779812345678;+14155552671');
    expect(checked.values?.contact_phone_labels).toBe('mobile;work');
    const parsed = parsePhonesCell(checked.values!.contact_phones!);
    expect(parsed.ok && parsed.phones.map((p) => p.country)).toEqual(['NP', 'US']);
  });
});

describe('buildRows: grouping by party_type + legal name (2026-12-16)', () => {
  const rec = (line: number, over: Partial<Record<string, string>>) => ({
    line,
    cells: masterRow(over),
  });

  it('groups repeated party_type + legal_name as additional contacts, duplicate only same contact', () => {
    const rows = buildRows([
      rec(2, {
        legal_name: 'Acme Pvt. Ltd.',
        pan_vat_no: '',
        contact_name: 'Sita',
        contact_emails: 'sita@example.com',
      }),
      rec(3, {
        legal_name: 'ACME PRIVATE LIMITED',
        pan_vat_no: '',
        contact_name: 'Ram',
        contact_emails: 'ram@example.com',
      }),
      rec(4, {
        legal_name: 'Acme Pvt. Ltd.',
        pan_vat_no: '',
        contact_name: 'Sita Again',
        contact_emails: 'SITA@example.com',
      }),
      rec(5, {
        party_type: 'vendor',
        legal_name: 'Acme Pvt. Ltd.',
        pan_vat_no: '',
        contact_name: 'Vendor Person',
        contact_emails: 'sita@example.com',
      }),
    ]);
    expect(rows.map((r) => r.status)).toEqual(['valid', 'valid', 'duplicate', 'valid']);
    expect(rows[2]!.issues[0]!.message).toBe(
      'Same email as line 2 of this file on this organization',
    );
    expect(countStatuses(rows)).toEqual({
      rowCount: 4,
      validCount: 3,
      createdCount: 0,
      duplicateCount: 1,
      errorCount: 0,
    });
  });

  it('keys identity on party_type + PAN when present, else party_type + normalised name', () => {
    expect(
      identityKey({ party_type: 'customer', legal_name: 'Acme Pvt. Ltd.', pan_vat_no: '12-34 5' }),
    ).toBe('customer:pan:12345');
    expect(
      identityKey({ party_type: 'customer', legal_name: 'Acme Pvt. Ltd.', pan_vat_no: '' }),
    ).toBe('customer:name:acme');
    expect(identityKey({ party_type: 'vendor', legal_name: 'X', pan_vat_no: '123456789' })).toBe(
      'vendor:pan:123456789',
    );
  });

  it('matches contacts on phones when no email, and on name when neither; no-contact repeat is duplicate', () => {
    const phones = buildRows([
      rec(2, {
        legal_name: 'Phone Co',
        pan_vat_no: '',
        contact_emails: '',
        contact_phones: '+9779812345678',
        contact_name: 'A',
      }),
      rec(3, {
        legal_name: 'Phone Co',
        pan_vat_no: '',
        contact_emails: '',
        contact_phones: '+977 9812345678',
        contact_name: 'A',
      }),
    ]);
    expect(phones.map((r) => r.status)).toEqual(['valid', 'duplicate']);
    const names = buildRows([
      rec(2, {
        legal_name: 'Name Co',
        pan_vat_no: '',
        contact_emails: '',
        contact_phones: '',
        contact_name: 'Sita',
      }),
      rec(3, {
        legal_name: 'Name Co',
        pan_vat_no: '',
        contact_emails: '',
        contact_phones: '',
        contact_name: ' sita ',
      }),
    ]);
    expect(names.map((r) => r.status)).toEqual(['valid', 'duplicate']);
    const noContact = buildRows([
      rec(2, { legal_name: 'Only Co', pan_vat_no: '', contact_emails: '', contact_name: '' }),
      rec(3, { legal_name: 'Only Co', pan_vat_no: '', contact_emails: '', contact_name: '' }),
    ]);
    expect(noContact.map((r) => r.status)).toEqual(['valid', 'duplicate']);
    expect(noContact[1]!.issues[0]!.message).toBe(
      'No new contact for this organization since line 2 of this file',
    );
  });

  it('clips without splitting a surrogate pair', () => {
    expect(clip('a\u{1F600}', 2)).toBe('a');
    const row = buildRows([
      rec(2, { legal_name: `${'x'.repeat(499)}\u{1F600}`, pan_vat_no: '' }),
    ])[0]!;
    expect((JSON.parse(JSON.stringify(row)) as { name: string }).name).toHaveLength(499);
  });
});

describe('the master template example row', () => {
  const quote = (cell: string) => `"${cell.replaceAll('"', '""')}"`;
  const csv = `${PARTY_IMPORT_COLUMNS.join(',')}\r\n${PARTY_IMPORT_EXAMPLE.map(quote).join(',')}\r\n`;
  it('imports with no issues, including the phones cell behind an apostrophe', () => {
    const rows = buildRows(readPartyCsv(csv).records);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.issues).toEqual([]);
    expect(rows[0]!.status).toBe('valid');
    const phonesAt = PARTY_IMPORT_COLUMNS.indexOf('contact_phones');
    const row = PARTY_IMPORT_EXAMPLE.map((cell, i) => (i === phonesAt ? `'${cell}` : cell));
    const quoted = buildRows(
      readPartyCsv(`${PARTY_IMPORT_COLUMNS.join(',')}\r\n${row.map(quote).join(',')}\r\n`).records,
    );
    expect(quoted[0]!.issues).toEqual([]);
    expect(quoted[0]!.values?.contact_phones).toMatch(/^\+977/);
  });
});
