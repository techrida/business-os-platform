import { PARTY_IMPORT_COLUMNS, PARTY_IMPORT_EXAMPLE, type PartyImportRow } from '@bos/contracts';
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

type Cells = Partial<Record<(typeof PARTY_IMPORT_COLUMNS)[number], string>>;

/** One master-schema line with all 19 columns filled from the example row, then `over`. */
const line = (over: Cells = {}): Record<string, string> => {
  const cells: Record<string, string> = {};
  PARTY_IMPORT_COLUMNS.forEach((column, index) => {
    cells[column] = PARTY_IMPORT_EXAMPLE[index]!;
  });
  return { ...cells, ...over };
};

/** A minimal valid customer row: only legal_name and contact_name are required. */
const minimal = (over: Cells = {}): Record<string, string> => ({
  party_type: '',
  legal_name: 'Himal Traders',
  contact_name: 'Sita Sharma',
  ...over,
});

const issueColumns = (cells: Record<string, string>) =>
  checkLine(cells).issues.map((issue) => issue.column);

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, commas and line breaks inside quotes, CRLF and a byte-order mark', () => {
    const text = '\ufeffa,b,c\r\n"x, y","say ""hi""","two\nlines"\r\n1,2,3\n';
    expect(parseCsv(text)).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'two\nlines'],
      ['1', '2', '3'],
    ]);
  });

  it('skips blank lines and keeps an empty trailing field', () => {
    expect(parseCsv('a,b\n\n1,\n')).toEqual([
      ['a', 'b'],
      ['1', ''],
    ]);
  });

  it('refuses an unterminated quote and a stray quote', () => {
    expect(() => parseCsv('a,b\n"open,1\n')).toThrow(PartyImportFileError);
    expect(() => parseCsv('a,b\nab"c,1\n')).toThrow(PartyImportFileError);
    expect(() => parseCsv('a,b\n"ab"c,1\n')).toThrow(PartyImportFileError);
  });
});

describe('startsLikeFormula', () => {
  it('flags a cell a spreadsheet would run as a formula', () => {
    expect(startsLikeFormula('=1+1')).toBe(true);
    expect(startsLikeFormula('+9779812345678')).toBe(true);
    expect(startsLikeFormula('-12')).toBe(true);
    expect(startsLikeFormula('@SUM(A1)')).toBe(true);
    expect(startsLikeFormula('Acme')).toBe(false);
  });
});

describe('readPartyCsv (19-column master schema)', () => {
  it('numbers data lines from 2 and accepts the columns in any order', () => {
    const csv = `contact_name,legal_name,party_type,contact_email_labels,contact_emails\nSita Sharma,Acme,customer,billing,sita@example.com\n`;
    const read = readPartyCsv(csv);
    expect(read.records).toHaveLength(1);
    expect(read.records[0]).toMatchObject({
      line: 2,
      cells: {
        legal_name: 'Acme',
        party_type: 'customer',
        contact_name: 'Sita Sharma',
        contact_emails: 'sita@example.com',
        contact_email_labels: 'billing',
      },
    });
  });

  it('accepts legacy aliases pan, address_country, contact_email and contact_phone', () => {
    const csv =
      'legal_name,contact_name,pan,address_country,contact_email,contact_phone\nAcme,Sita Sharma,123456789,NP,sita@example.com,+977 9812345678\n';
    const read = readPartyCsv(csv);
    expect(read.records[0]!.cells).toMatchObject({
      pan_vat_no: '123456789',
      country: 'NP',
      contact_emails: 'sita@example.com',
      contact_phones: '+977 9812345678',
    });
  });

  it('refuses unknown columns, missing legal_name/contact_name, bad shapes, control characters and limits', () => {
    expect(() => readPartyCsv('legal_name,contact_name,whatever\nA,Sita,B\n')).toThrow(
      /Unknown column/,
    );
    expect(() => readPartyCsv('contact_name\nSita\n')).toThrow(/legal_name.*missing/);
    expect(() => readPartyCsv('legal_name\nAcme\n')).toThrow(/contact_name.*missing/);
    expect(() => readPartyCsv('legal_name,contact_name,legal_name\nA,Sita,B\n')).toThrow(/twice/);
    expect(() => readPartyCsv('legal_name,contact_name\n')).toThrow(/no rows/);
    expect(() => readPartyCsv('')).toThrow(/empty/);
    expect(() => readPartyCsv('legal_name,contact_name\nAcme,Sita,extra\n')).toThrow(/more fields/);
    expect(() => readPartyCsv('legal_name,contact_name\nAcme\u0000Co,Sita\n')).toThrow(
      /control characters/,
    );
    expect(() => readPartyCsv('legal_name,contact_name\nAcme\tCo,Sita\n')).not.toThrow();
    const many =
      'legal_name,contact_name\n' +
      Array.from({ length: 2001 }, (_, i) => `V${i},C${i}`).join('\n');
    expect(() => readPartyCsv(many)).toThrow(/more than 2000/);
    expect(() => readPartyCsv('legal_name,contact_name\nAcme,"never closed\n')).toThrow(
      PartyImportFileError,
    );
  });
});

describe('checkLine (19-column master schema)', () => {
  it('needs only legal_name and contact_name; blank party_type defaults to customer with Q-3/Q-4 defaults', () => {
    const checked = checkLine(minimal());
    expect(checked.issues).toEqual([]);
    expect(checked.values).toMatchObject({
      party_type: 'customer',
      legal_name: 'Himal Traders',
      contact_name: 'Sita Sharma',
      country: 'NP',
      kind: 'company',
      default_currency: 'NPR',
      vat_registered: 'no',
      contact_country: 'NP',
      website: '',
      industry: '',
      pan_vat_no: '',
      address_line: '',
      address_city: '',
      contact_emails: '',
      contact_phones: '',
      contact_phone_labels: '',
      contact_email_labels: '',
      contact_is_primary: '',
    });
  });

  it('accepts the master example row with every column filled and normalises it', () => {
    const checked = checkLine(line());
    expect(checked.issues).toEqual([]);
    expect(checked.values).toMatchObject({
      party_type: 'customer',
      legal_name: 'Himalayan Traders Pvt. Ltd.',
      website: 'https://example.com/',
      pan_vat_no: '123456789',
      industry: 'Retail',
      kind: 'company',
      vat_registered: 'no',
      address_line: 'Thapathali Marg 12',
      address_city: 'Kathmandu',
      country: 'NP',
      default_currency: 'NPR',
      contact_name: 'Sita Sharma',
      contact_title: 'Accounts Manager',
      contact_emails: 'accounts@example.com;sita@example.com',
      contact_phones: '+9779812345678;+97714123456',
      contact_phone_labels: 'mobile;landline',
      contact_country: 'NP',
      contact_is_primary: 'yes',
      contact_email_labels: 'billing;work',
    });
  });

  it('rejects a missing contact_name (Q-1 strict) even when emails and phones are present', () => {
    const checked = checkLine({
      party_type: 'customer',
      legal_name: 'Acme',
      contact_name: '',
      contact_emails: 'sita@example.com',
      contact_phones: '+977 9812345678',
    });
    expect(checked.issues.map((issue) => issue.column)).toContain('contact_name');
    expect(checked.values).toBeUndefined();
  });

  it('accepts customer, vendor and partner rows with the shared industry/kind/vat columns', () => {
    for (const partyType of ['customer', 'vendor', 'partner'] as const) {
      const checked = checkLine(
        line({
          party_type: partyType,
          industry: 'Retail',
          kind: 'proprietor',
          vat_registered: 'yes',
        }),
      );
      expect(checked.issues, partyType).toEqual([]);
      expect(checked.values).toMatchObject({
        party_type: partyType,
        industry: 'Retail',
        kind: 'proprietor',
        vat_registered: 'yes',
      });
    }
  });

  it('requires a known party_type and a legal_name with letters or digits', () => {
    expect(issueColumns(line({ party_type: 'individual' }))).toEqual(['party_type']);
    expect(issueColumns(minimal({ legal_name: '' }))).toEqual(['legal_name']);
    expect(issueColumns(minimal({ legal_name: '!!!' }))).toEqual(['legal_name']);
    expect(issueColumns(minimal({ legal_name: 'A'.repeat(201) }))).toEqual(['legal_name']);
  });

  it('reads kind company|proprietor|foreign, derives a blank kind from the country and refuses mismatches (S-3/Q-4)', () => {
    expect(checkLine(minimal({ kind: 'company' })).values?.kind).toBe('company');
    expect(checkLine(minimal({ kind: 'proprietor' })).values?.kind).toBe('proprietor');
    expect(
      checkLine(minimal({ kind: 'foreign', country: 'US', pan_vat_no: '' })).values?.kind,
    ).toBe('foreign');
    expect(checkLine(minimal({ country: 'IN', kind: '' })).values).toMatchObject({
      country: 'IN',
      kind: 'foreign',
      default_currency: 'INR',
      contact_country: 'IN',
    });
    expect(checkLine(minimal({ country: 'US', kind: '' })).values).toMatchObject({
      kind: 'foreign',
      default_currency: 'USD',
    });
    expect(issueColumns(minimal({ kind: 'individual' }))).toEqual(['kind']);
    expect(issueColumns(minimal({ kind: 'sole_proprietor' }))).toEqual(['kind']);
    expect(issueColumns(minimal({ kind: 'foreign', country: 'NP' }))).toEqual(['kind']);
    expect(issueColumns(minimal({ kind: 'company', country: 'US' }))).toEqual(['kind']);
  });

  it('holds a Nepal row to a nine-digit PAN and leaves a foreign tax id loose', () => {
    expect(issueColumns(minimal({ pan_vat_no: '12345', country: 'NP' }))).toEqual(['pan_vat_no']);
    expect(issueColumns(minimal({ pan_vat_no: 'AB-12345', country: 'NP' }))).toEqual([
      'pan_vat_no',
    ]);
    expect(checkLine(minimal({ pan_vat_no: '123456789', country: 'NP' })).values?.pan_vat_no).toBe(
      '123456789',
    );
    expect(
      checkLine(minimal({ pan_vat_no: 'ein-12345', country: 'US', kind: 'foreign', website: '' }))
        .values?.pan_vat_no,
    ).toBe('EIN-12345');
    expect(issueColumns(minimal({ pan_vat_no: '-----', country: 'NP' }))).toEqual(['pan_vat_no']);
  });

  it('validates website, vat_registered, currency, address pair, emails, phones, labels and contact flags', () => {
    expect(checkLine(minimal({ website: 'example.com/about' })).values?.website).toBe(
      'https://example.com/about',
    );
    expect(issueColumns(minimal({ website: 'javascript:alert(1)' }))).toEqual(['website']);
    expect(issueColumns(minimal({ vat_registered: 'maybe' }))).toEqual(['vat_registered']);
    expect(issueColumns(minimal({ default_currency: 'EUR' }))).toEqual(['default_currency']);
    expect(issueColumns(minimal({ address_line: 'Road 1', address_city: '' }))).toEqual([
      'address_city',
    ]);
    expect(issueColumns(minimal({ address_line: '', address_city: 'Kathmandu' }))).toEqual([
      'address_line',
    ]);
    expect(issueColumns(minimal({ contact_emails: 'bad' }))).toEqual(['contact_emails']);
    expect(issueColumns(minimal({ contact_phones: '+977 123' }))).toEqual(['contact_phones']);
    expect(issueColumns(minimal({ contact_country: 'ZZ' }))).toEqual(['contact_country']);
  });

  it('checks contact_email_labels count and values (I-1)', () => {
    const ok = checkLine(
      minimal({
        contact_emails: 'ACCOUNTS@Example.com; billing@example.com',
        contact_email_labels: "'Billing; Work",
      }),
    );
    expect(ok.issues).toEqual([]);
    expect(ok.values?.contact_emails).toBe('accounts@example.com;billing@example.com');
    expect(ok.values?.contact_email_labels).toBe('billing;work');

    expect(
      issueColumns(
        minimal({ contact_emails: 'a@example.com;b@example.com', contact_email_labels: 'billing' }),
      ),
    ).toEqual(['contact_email_labels']);
    expect(
      issueColumns(
        minimal({ contact_emails: 'a@example.com', contact_email_labels: 'billing; pager' }),
      ),
    ).toEqual(['contact_email_labels']);
    expect(issueColumns(minimal({ contact_emails: '', contact_email_labels: 'billing' }))).toEqual([
      'contact_email_labels',
    ]);
    expect(
      issueColumns(
        minimal({
          contact_emails: 'a@example.com;b@example.com',
          contact_email_labels: 'work;;other',
        }),
      ),
    ).toEqual(['contact_email_labels']);
  });

  it('checks contact_phone_labels: one valid label per phone, required by phones', () => {
    expect(
      issueColumns(minimal({ contact_phones: '+977 9812345678', contact_phone_labels: 'work' })),
    ).toEqual([]);
    expect(
      issueColumns(
        minimal({
          contact_phones: '+977 9812345678; +1 4155552671',
          contact_phone_labels: 'mobile',
        }),
      ),
    ).toEqual(['contact_phone_labels']);
    expect(
      issueColumns(minimal({ contact_phones: '+977 9812345678', contact_phone_labels: 'pager' })),
    ).toEqual(['contact_phone_labels']);
    expect(issueColumns(minimal({ contact_phones: '', contact_phone_labels: 'mobile' }))).toEqual([
      'contact_phone_labels',
    ]);
  });

  it('keeps the formula guard on free-text cells and not on phones, emails or flags', () => {
    expect(issueColumns(minimal({ legal_name: '=HYPERLINK("http://x")' }))).toEqual(['legal_name']);
    expect(issueColumns(minimal({ contact_name: '+CMD()' }))).toEqual(['contact_name']);
    expect(issueColumns(minimal({ contact_title: '@SUM(A1)' }))).toEqual(['contact_title']);
    expect(issueColumns(minimal({ industry: '-Retail' }))).toEqual(['industry']);
    expect(issueColumns(minimal({ address_line: '=1+1', address_city: 'Kathmandu' }))).toEqual([
      'address_line',
    ]);
    expect(
      issueColumns(
        minimal({
          contact_emails: 'a@example.com',
          contact_email_labels: 'billing',
          contact_phones: '+977 9812345678',
          contact_phone_labels: 'mobile',
          contact_is_primary: 'yes',
        }),
      ),
    ).toEqual([]);
  });
});

describe('identityKey', () => {
  it('keys identity on PAN when present, else the normalised legal name, across party types', () => {
    expect(identityKey({ legal_name: 'Acme Pvt. Ltd.', pan_vat_no: '' })).toBe('name:acme');
    expect(identityKey({ legal_name: 'acme', pan_vat_no: '' })).toBe('name:acme');
    expect(identityKey({ legal_name: 'Acme', pan_vat_no: 'ab-12345' })).toBe('pan:AB12345');
    expect(identityKey({ legal_name: '---', pan_vat_no: '' })).toBeNull();
  });
});

describe('buildRows: organisation grouping across party types (I-2)', () => {
  it('groups the same normalised legal_name across party types; distinct contacts stay valid and add roles', () => {
    const rows = buildRows([
      {
        line: 2,
        cells: minimal({
          party_type: 'customer',
          legal_name: 'Acme Pvt. Ltd.',
          contact_name: 'Sita Sharma',
          contact_emails: 'sita@acme.com',
        }),
      },
      {
        line: 3,
        cells: minimal({
          party_type: 'vendor',
          legal_name: 'ACME',
          contact_name: 'Ram Karki',
          contact_emails: 'ram@acme.com',
        }),
      },
      {
        line: 4,
        cells: minimal({
          party_type: 'partner',
          legal_name: 'Acme',
          contact_name: 'Gita Rai',
          contact_emails: 'gita@acme.com',
        }),
      },
    ]);
    expect(rows.map((row) => row.status)).toEqual(['valid', 'valid', 'valid']);
    expect(rows.map((row) => row.values?.party_type)).toEqual(['customer', 'vendor', 'partner']);
  });

  it('marks a repeated contact (email, else phone, else name) on the same organisation as duplicate', () => {
    const rows = buildRows([
      {
        line: 2,
        cells: minimal({
          legal_name: 'Acme.',
          contact_name: 'Sita Sharma',
          contact_emails: 'sita@acme.com',
        }),
      },
      {
        line: 3,
        cells: minimal({
          party_type: 'vendor',
          legal_name: 'Acme',
          contact_name: 'Sita Sharma',
          contact_emails: 'SITA@ACME.COM',
        }),
      },
      {
        line: 4,
        cells: minimal({
          legal_name: 'Acme',
          contact_name: 'Different Name',
          contact_emails: '',
          contact_phones: '+977 9812345678',
        }),
      },
      {
        line: 5,
        cells: minimal({
          legal_name: 'Acme',
          contact_name: 'Another Name',
          contact_emails: '',
          contact_phones: '+977 9812345678',
        }),
      },
      {
        line: 6,
        cells: minimal({
          legal_name: 'Acme',
          contact_name: 'Sita Sharma',
          contact_emails: '',
          contact_phones: '',
        }),
      },
      {
        line: 7,
        cells: minimal({
          legal_name: 'Acme',
          contact_name: 'Sita Sharma',
          contact_emails: '',
          contact_phones: '',
        }),
      },
    ]);
    expect(rows.map((row) => row.status)).toEqual([
      'valid',
      'duplicate',
      'valid',
      'duplicate',
      'valid',
      'duplicate',
    ]);
    expect(rows[1]!.issues[0]!.message).toMatch(/Same email as line 2/);
    expect(rows[3]!.issues[0]!.message).toMatch(/Same phone as line 4/);
    expect(rows[5]!.issues[0]!.message).toMatch(/Same name as line 6/);
  });

  it('makes a duplicate contact_is_primary=yes for the same organisation a row error (Q-1)', () => {
    const rows = buildRows([
      {
        line: 2,
        cells: minimal({
          legal_name: 'Acme',
          contact_name: 'Sita Sharma',
          contact_emails: 'sita@acme.com',
          contact_is_primary: 'yes',
        }),
      },
      {
        line: 3,
        cells: minimal({
          legal_name: 'Acme',
          contact_name: 'Ram Karki',
          contact_emails: 'ram@acme.com',
          contact_is_primary: 'yes',
        }),
      },
      {
        line: 4,
        cells: minimal({
          legal_name: 'Acme',
          contact_name: 'Gita Rai',
          contact_emails: 'gita@acme.com',
          contact_is_primary: 'no',
        }),
      },
    ]);
    expect(rows.map((row) => row.status)).toEqual(['valid', 'error', 'valid']);
    expect(rows[1]!.issues[0]!.column).toBe('contact_is_primary');
    expect(rows[1]!.issues[0]!.message).toMatch(
      /only one contact per organization can be primary/i,
    );
    expect(rows[1]!.values).toBeUndefined();
  });

  it('treats a blank first contact_is_primary (default primary) as occupying the primary slot', () => {
    const rows = buildRows([
      {
        line: 2,
        cells: minimal({ legal_name: 'Acme', contact_emails: 'a@acme.com' }),
      },
      {
        line: 3,
        cells: minimal({
          legal_name: 'Acme',
          contact_name: 'Ram',
          contact_emails: 'b@acme.com',
          contact_is_primary: 'yes',
        }),
      },
    ]);
    expect(rows.map((row) => row.status)).toEqual(['valid', 'error']);
  });

  it('keeps different PANs apart even with the same legal name, and groups the same PAN with different names', () => {
    const byPan = buildRows([
      {
        line: 2,
        cells: minimal({
          legal_name: 'Acme',
          pan_vat_no: '123456789',
          contact_name: 'Sita Sharma',
          contact_emails: 'sita@acme.com',
        }),
      },
      {
        line: 3,
        cells: minimal({
          legal_name: 'Acme',
          pan_vat_no: '987654321',
          contact_name: 'Sita Sharma',
          contact_emails: 'sita@acme.com',
        }),
      },
    ]);
    expect(byPan.map((row) => row.status)).toEqual(['valid', 'valid']);

    const samePan = buildRows([
      {
        line: 2,
        cells: minimal({
          legal_name: 'Acme Pvt. Ltd.',
          pan_vat_no: '123456789',
          contact_name: 'Sita Sharma',
          contact_emails: 'sita@acme.com',
        }),
      },
      {
        line: 3,
        cells: minimal({
          party_type: 'vendor',
          legal_name: 'Acme Trading',
          pan_vat_no: '123456789',
          contact_name: 'Sita Sharma',
          contact_emails: 'sita@acme.com',
        }),
      },
    ]);
    expect(samePan.map((row) => row.status)).toEqual(['valid', 'duplicate']);
  });

  it('keeps every problem of a refused line on its column and omits its values', () => {
    const rows = buildRows([
      {
        line: 2,
        cells: minimal({
          legal_name: '',
          contact_name: '',
          website: 'not a url',
          pan_vat_no: '123',
          contact_emails: 'bad',
        }),
      },
    ]);
    expect(rows[0]!.status).toBe('error');
    expect(rows[0]!.values).toBeUndefined();
    expect(rows[0]!.issues.map((issue) => issue.column)).toEqual(
      expect.arrayContaining([
        'legal_name',
        'contact_name',
        'website',
        'pan_vat_no',
        'contact_emails',
      ]),
    );
  });

  it('counts statuses for the batch', () => {
    const rows: PartyImportRow[] = [
      { line: 2, name: 'A', pan: null, status: 'valid', issues: [] },
      { line: 3, name: 'B', pan: null, status: 'duplicate', issues: [] },
      { line: 4, name: 'C', pan: null, status: 'error', issues: [] },
      { line: 5, name: 'D', pan: null, status: 'created', issues: [] },
    ];
    expect(countStatuses(rows)).toEqual({
      rowCount: 4,
      validCount: 1,
      createdCount: 1,
      duplicateCount: 1,
      errorCount: 1,
    });
  });
});

describe('clip', () => {
  it('cuts without splitting a surrogate pair', () => {
    expect(clip('ab', 5)).toBe('ab');
    const emoji = '\u{1F600}';
    expect(clip(`a${emoji}`, 2)).toBe('a');
    expect(clip(`a${emoji}b`, 3)).toBe(`a${emoji}`);
  });
});
