import {
  PARTY_IMPORT_COLUMNS,
  PARTY_IMPORT_EXAMPLE,
  PARTY_IMPORT_REQUIRED,
  type PartyImportDetail,
  type Permission,
} from '@bos/contracts';
import { expect, it } from 'vitest';

import { csvCell } from '@/lib/csv';

import {
  choiceValue,
  errorReportCsv,
  exampleRow,
  importSlugOf,
  mayImport,
  requiredColumns,
  slugOfKind,
  templateColumns,
  templateCsv,
  templateXlsx,
} from './import-view';

it('maps old and new URL words to the one master import screen, and refuses anything else', () => {
  expect(importSlugOf('parties')).toBe('parties');
  expect(importSlugOf('customers')).toBe('parties');
  expect(importSlugOf('vendors')).toBe('parties');
  expect(importSlugOf('suppliers')).toBeNull();
  expect(importSlugOf('__proto__')).toBeNull();
  expect(slugOfKind('customer')).toBe('parties');
  expect(slugOfKind('vendor')).toBe('parties');
  expect(slugOfKind('partner')).toBe('parties');
  expect(slugOfKind('party')).toBe('parties');
});

it('writes the one master template with exactly the 19 contract columns A:S and one valid example row', () => {
  const [header, example] = templateCsv().replace('\ufeff', '').trim().split('\r\n');
  expect(PARTY_IMPORT_COLUMNS).toHaveLength(19);
  expect(PARTY_IMPORT_COLUMNS[0]).toBe('party_type');
  expect(PARTY_IMPORT_COLUMNS[18]).toBe('contact_email_labels');
  expect(header).toBe(PARTY_IMPORT_COLUMNS.map((c) => `"${c}"`).join(','));
  expect(example).toBe(PARTY_IMPORT_EXAMPLE.map((c) => csvCell(c)).join(','));
  expect(example?.split('","')).toHaveLength(19);
  expect(requiredColumns()).toEqual(PARTY_IMPORT_REQUIRED);
  expect(requiredColumns()).toEqual(['legal_name', 'contact_name']);
  expect(templateColumns()).toEqual(PARTY_IMPORT_COLUMNS);
  expect(exampleRow()).toEqual(PARTY_IMPORT_EXAMPLE);
});

it('writes the same master template as an .xlsx workbook', async () => {
  const bytes = await templateXlsx();
  expect(bytes.byteLength).toBeGreaterThan(100);
  expect(bytes.subarray(0, 2).toString('utf8')).toBe('PK');
});

it('opens for any import role grant and refuses when none is held', () => {
  for (const grant of ['customer.write', 'vendor.write', 'partners.write'] as const) {
    expect(mayImport(new Map([[grant as Permission, 'all']]))).toBe(true);
  }
  expect(mayImport(new Map<Permission, string>())).toBe(false);
  expect(mayImport(new Map([['customer.read', 'all'] as [Permission, string]]))).toBe(false);
});

it('spells the Q-7 choice control value for new and attach rows', () => {
  expect(choiceValue({})).toBe('new');
  expect(choiceValue({ resolution: 'new' })).toBe('new');
  expect(choiceValue({ resolution: 'attach' })).toBe('new');
  expect(
    choiceValue({
      resolution: 'attach',
      targetPartyId: '44444444-4444-4444-8444-444444444444',
    }),
  ).toBe('attach:44444444-4444-4444-8444-444444444444');
});

const detail = (rows: PartyImportDetail['rows']): PartyImportDetail => ({
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'party',
  status: 'previewed',
  fileName: 'x.csv',
  rowCount: rows.length,
  validCount: 0,
  createdCount: 0,
  duplicateCount: 0,
  errorCount: 0,
  createdByUserId: '22222222-2222-4222-8222-222222222222',
  createdAt: '2026-11-21T04:00:00.000Z',
  committedAt: null,
  rows,
});

it('lists only the lines that need attention in the error report, and neutralises formula text from the file', () => {
  const csv = errorReportCsv(
    detail([
      { line: 2, name: 'Fine', pan: null, status: 'valid', issues: [] },
      {
        line: 3,
        name: '=HYPERLINK("http://evil")',
        pan: '123',
        status: 'error',
        issues: [
          { column: 'pan_vat_no', message: 'bad' },
          { column: null, message: 'also' },
        ],
      },
      {
        line: 4,
        name: 'Twin',
        pan: '999999999',
        status: 'duplicate',
        issues: [{ column: null, message: 'Already exists' }],
      },
      { line: 5, name: 'Made', pan: null, status: 'created', issues: [] },
    ]),
  );
  const lines = csv.replace('\ufeff', '').trim().split('\r\n');
  expect(lines).toEqual([
    '"Line","Name","PAN","Result","Problems"',
    '"3","\'=HYPERLINK(""http://evil"")","123","Needs fixing","pan_vat_no: bad; also"',
    '"4","Twin","999999999","Already exists","Already exists"',
  ]);
});
