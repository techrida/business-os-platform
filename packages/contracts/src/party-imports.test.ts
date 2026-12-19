import { describe, expect, it } from 'vitest';

import { DEFAULT_ROLE_PERMISSIONS } from './authz.js';
import { SalesVatRegisterQuerySchema, SalesVatRegisterSchema } from './invoicing.js';
import {
  PARTY_IMPORT_BATCH_KINDS,
  PARTY_IMPORT_COLUMN_ALIASES,
  PARTY_IMPORT_COLUMNS,
  PARTY_IMPORT_EXAMPLE,
  PARTY_IMPORT_KINDS,
  PARTY_IMPORT_MAX_BYTES,
  PARTY_IMPORT_MAX_ROWS,
  PARTY_IMPORT_REQUIRED,
  PARTY_TYPES,
  PartyImportRowSchema,
  ResolvePartyImportRowBodySchema,
  checkPartyImportPlace,
  formatEmailLabelsCell,
  formatPhonesCell,
  parseEmailLabelsCell,
  parsePhonesCell,
} from './party-imports.js';

/** The example row as the cells of one line, with `changes` laid over it. */
const exampleCells = (changes: Record<string, string> = {}): Record<string, string> => {
  const cells: Record<string, string> = {};
  PARTY_IMPORT_COLUMNS.forEach((column, index) => {
    cells[column] = PARTY_IMPORT_EXAMPLE[index]!;
  });
  return { ...cells, ...changes };
};

describe('phones cell (FX9)', () => {
  it('reads semicolon-separated numbers, takes each country from its code and makes the first primary', () => {
    expect(parsePhonesCell('+1 4155552671; +977 9812345678')).toEqual({
      ok: true,
      phones: [
        { country: 'US', e164: '+14155552671', isPrimary: true },
        { country: 'NP', e164: '+9779812345678', isPrimary: false },
      ],
    });
  });

  it('gives a shared calling code its main country, not the smaller region of the number (R6A)', () => {
    expect(parsePhonesCell('+44 7911 123456; +39 06 69812345')).toEqual({
      ok: true,
      phones: [
        { country: 'GB', e164: '+447911123456', isPrimary: true },
        { country: 'IT', e164: '+390669812345', isPrimary: false },
      ],
    });
  });

  it('drops spaces, hyphens and brackets inside a number, and takes plain E.164', () => {
    const parsed = parsePhonesCell('+977 (1) 412-3456;+14155552671');
    expect(parsed.ok && parsed.phones.map((p) => [p.country, p.e164])).toEqual([
      ['NP', '+97714123456'],
      ['US', '+14155552671'],
    ]);
  });

  it('reads an empty cell as no numbers, and its own canonical text back to the same numbers', () => {
    expect(parsePhonesCell('')).toEqual({ ok: true, phones: [] });
    const parsed = parsePhonesCell('+1 4155552671; +977 9812345678');
    if (!parsed.ok) throw new Error(parsed.message);
    const text = formatPhonesCell(parsed.phones);
    expect(text).toBe('+14155552671;+9779812345678');
    expect(parsePhonesCell(text)).toEqual(parsed);
  });

  it("reads the template's own cell back, which carries the spreadsheet formula guard's apostrophe", () => {
    const parsed = parsePhonesCell(`'${PARTY_IMPORT_EXAMPLE[14]}`);
    expect(parsed.ok && parsed.phones.map((p) => p.e164)).toEqual([
      '+9779812345678',
      '+97714123456',
    ]);
    expect(parsePhonesCell("''+9779812345678").ok).toBe(false);
  });

  it('refuses a number its country rejects, with a message', () => {
    const parsed = parsePhonesCell('+977 123');
    expect(parsed.ok).toBe(false);
    // Too short to be E.164 at all, so the E.164 rule speaks first; the message names the item.
    expect(!parsed.ok && parsed.message).toMatch(/^"\+977 123": .+/);
    const landline = parsePhonesCell('+977 012345678');
    expect(!landline.ok && landline.message).toMatch(/leading 0 of a Nepal number/);
  });

  it('refuses a number without +, other characters, an empty item, a repeat and too many numbers', () => {
    expect(parsePhonesCell('9812345678').ok).toBe(false);
    expect(parsePhonesCell('+977 98123x45678').ok).toBe(false);
    expect(parsePhonesCell('+977 9812345678;;+14155552671').ok).toBe(false);
    expect(parsePhonesCell('+977 9812345678; +9779812345678').ok).toBe(false);
    expect(parsePhonesCell('+999 1234567').ok).toBe(false);
    const six = [
      '+9779812345671',
      '+9779812345672',
      '+9779812345673',
      '+9779812345674',
      '+9779812345675',
      '+9779812345676',
    ].join(';');
    expect(parsePhonesCell(six).ok).toBe(false);
  });
});

describe('email labels cell (I-1)', () => {
  it('reads one label per email, trims, lower-cases and round-trips', () => {
    expect(parseEmailLabelsCell(' Work ; BILLING ')).toEqual({
      ok: true,
      labels: ['work', 'billing'],
    });
    expect(parseEmailLabelsCell(`'work;personal`)).toEqual({
      ok: true,
      labels: ['work', 'personal'],
    });
    expect(parseEmailLabelsCell('')).toEqual({ ok: true, labels: [] });
    expect(formatEmailLabelsCell(['billing', 'other'])).toBe('billing;other');
  });

  it('refuses unknown labels, empty items and invalid text', () => {
    for (const bad of ['work; pager', 'work;', ';;', 'work ;; billing']) {
      expect(parseEmailLabelsCell(bad).ok, bad).toBe(false);
    }
  });
});

describe('unified master-schema row place checks', () => {
  it('accepts the master example row and normalises place, website, PAN, kind, VAT, currency, emails, labels and phones', () => {
    const checked = checkPartyImportPlace(exampleCells());
    expect(checked.issues).toEqual([]);
    expect(checked.values).toMatchObject({
      website: 'https://example.com/',
      pan_vat_no: '123456789',
      kind: 'company',
      vat_registered: 'no',
      address_line: 'Thapathali Marg 12',
      address_city: 'Kathmandu',
      country: 'NP',
      default_currency: 'NPR',
      contact_emails: 'accounts@example.com;sita@example.com',
      contact_phones: '+9779812345678;+97714123456',
      contact_phone_labels: 'mobile;landline',
      contact_country: 'NP',
      contact_is_primary: 'yes',
      contact_email_labels: 'billing;work',
    });
  });

  it('lets the whole address be left out, but not half of one', () => {
    expect(
      checkPartyImportPlace(exampleCells({ address_line: '', address_city: '' })).issues,
    ).toEqual([]);
    expect(
      checkPartyImportPlace(exampleCells({ address_city: '' })).issues.map((i) => i.column),
    ).toEqual(['address_city']);
    expect(
      checkPartyImportPlace(exampleCells({ address_line: '' })).issues.map((i) => i.column),
    ).toEqual(['address_line']);
  });

  it('defaults country to NP, kind/currency/VAT from it, and contact_country to country (Q-3/Q-4)', () => {
    const np = checkPartyImportPlace(
      exampleCells({
        country: '',
        kind: '',
        default_currency: '',
        vat_registered: '',
        contact_country: '',
      }),
    );
    expect(np.issues).toEqual([]);
    expect(np.values).toMatchObject({
      country: 'NP',
      kind: 'company',
      default_currency: 'NPR',
      vat_registered: 'no',
      contact_country: 'NP',
    });

    const india = checkPartyImportPlace(
      exampleCells({ country: 'in', kind: '', default_currency: '', contact_country: '' }),
    );
    expect(india.issues).toEqual([]);
    expect(india.values).toMatchObject({
      country: 'IN',
      kind: 'foreign',
      default_currency: 'INR',
      contact_country: 'IN',
    });

    const us = checkPartyImportPlace(
      exampleCells({ country: 'US', kind: '', default_currency: '', pan_vat_no: '' }),
    );
    expect(us.issues).toEqual([]);
    expect(us.values).toMatchObject({ kind: 'foreign', default_currency: 'USD' });

    const own = checkPartyImportPlace(exampleCells({ contact_country: 'us' }));
    expect(own.values.contact_country).toBe('US');
  });

  it('refuses unknown country, kind/currency mismatches and malformed flags', () => {
    for (const country of ['ZZ', 'Nepal'])
      expect(checkPartyImportPlace(exampleCells({ country })).issues.map((i) => i.column)).toEqual([
        'country',
      ]);
    for (const contact_country of ['ZZ', 'India'])
      expect(
        checkPartyImportPlace(exampleCells({ contact_country })).issues.map((i) => i.column),
      ).toEqual(['contact_country']);
    expect(
      checkPartyImportPlace(exampleCells({ kind: 'individual' })).issues.map((i) => i.column),
    ).toEqual(['kind']);
    expect(
      checkPartyImportPlace(exampleCells({ kind: 'foreign', country: 'NP' })).issues.map(
        (i) => i.column,
      ),
    ).toEqual(['kind']);
    expect(
      checkPartyImportPlace(
        exampleCells({ kind: 'company', country: 'US', pan_vat_no: '' }),
      ).issues.map((i) => i.column),
    ).toEqual(['kind']);
    expect(
      checkPartyImportPlace(exampleCells({ default_currency: 'EUR' })).issues.map((i) => i.column),
    ).toEqual(['default_currency']);
    expect(
      checkPartyImportPlace(exampleCells({ vat_registered: 'maybe' })).issues.map((i) => i.column),
    ).toEqual(['vat_registered']);
    expect(
      checkPartyImportPlace(exampleCells({ contact_is_primary: 'sometimes' })).issues.map(
        (i) => i.column,
      ),
    ).toEqual(['contact_is_primary']);
  });

  it('validates website, PAN shape, Nepal PAN rule and accepts foreign tax ids', () => {
    expect(
      checkPartyImportPlace(exampleCells({ website: 'example.com/about' })).values.website,
    ).toBe('https://example.com/about');
    expect(
      checkPartyImportPlace(exampleCells({ website: 'javascript:alert(1)' })).issues.map(
        (i) => i.column,
      ),
    ).toEqual(['website']);
    expect(
      checkPartyImportPlace(exampleCells({ pan_vat_no: '12345' })).issues.map((i) => i.column),
    ).toEqual(['pan_vat_no']);
    expect(
      checkPartyImportPlace(exampleCells({ pan_vat_no: '12 34' })).issues.map((i) => i.column),
    ).toEqual(['pan_vat_no']);
    expect(
      checkPartyImportPlace(
        exampleCells({ country: 'US', kind: 'foreign', pan_vat_no: 'ein-12345' }),
      ).values.pan_vat_no,
    ).toBe('EIN-12345');
  });

  it('accepts legacy header aliases pan, contact_email, contact_phone and address_country', () => {
    const legacy = exampleCells({
      contact_email: 'Alias@Example.com',
      pan: '987654321',
      contact_phone: '+1 4155552671',
      address_country: 'US',
      kind: 'foreign',
      contact_email_labels: 'billing',
      contact_phone_labels: 'mobile',
    });
    delete legacy.contact_emails;
    delete legacy.contact_phones;
    delete legacy.country;
    delete legacy.pan_vat_no;
    const checked = checkPartyImportPlace(legacy);
    expect(checked.issues).toEqual([]);
    expect(checked.values).toMatchObject({
      contact_emails: 'alias@example.com',
      contact_phones: '+14155552671',
      country: 'US',
      pan_vat_no: '987654321',
    });
    expect(PARTY_IMPORT_COLUMN_ALIASES).toEqual({
      pan: 'pan_vat_no',
      address_country: 'country',
      contact_email: 'contact_emails',
      contact_phone: 'contact_phones',
    });
  });

  it('reports bad emails and phones on their columns', () => {
    expect(
      checkPartyImportPlace(exampleCells({ contact_emails: 'bad' })).issues.map((i) => i.column),
    ).toEqual(['contact_emails']);
    expect(
      checkPartyImportPlace(exampleCells({ contact_phones: '+977 123' })).issues.map(
        (i) => i.column,
      ),
    ).toEqual(['contact_phones']);
  });

  it('checks contact_phone_labels: one valid label per phone, required by phones', () => {
    const columns = (over: Record<string, string>) =>
      checkPartyImportPlace(exampleCells(over)).issues.map((i) => i.column);
    expect(columns({ contact_phone_labels: 'mobile' })).toEqual(['contact_phone_labels']);
    expect(columns({ contact_phone_labels: 'mobile; pager' })).toEqual(['contact_phone_labels']);
    expect(columns({ contact_phone_labels: 'mobile;' })).toEqual(['contact_phone_labels']);
    expect(columns({ contact_phones: '', contact_phone_labels: 'mobile' })).toEqual([
      'contact_phone_labels',
    ]);
    expect(
      checkPartyImportPlace(exampleCells({ contact_phone_labels: '' })).values.contact_phone_labels,
    ).toBe('');
  });

  it('checks contact_email_labels: count must match contact_emails and values must be known labels', () => {
    const columns = (over: Record<string, string>) =>
      checkPartyImportPlace(exampleCells(over)).issues.map((i) => i.column);
    expect(columns({ contact_email_labels: 'billing' })).toEqual(['contact_email_labels']);
    expect(columns({ contact_email_labels: 'billing; pager' })).toEqual(['contact_email_labels']);
    expect(columns({ contact_emails: '', contact_email_labels: 'billing' })).toEqual([
      'contact_email_labels',
    ]);
    expect(
      checkPartyImportPlace(exampleCells({ contact_email_labels: '' })).values.contact_email_labels,
    ).toBe('');
  });
});

describe('unified party import template and Q-7 row shapes', () => {
  it('is one 19-column master schema A:S in exact order; only legal_name and contact_name required', () => {
    expect(PARTY_IMPORT_COLUMNS).toEqual([
      'party_type',
      'legal_name',
      'website',
      'pan_vat_no',
      'industry',
      'kind',
      'vat_registered',
      'address_line',
      'address_city',
      'country',
      'default_currency',
      'contact_name',
      'contact_title',
      'contact_emails',
      'contact_phones',
      'contact_phone_labels',
      'contact_country',
      'contact_is_primary',
      'contact_email_labels',
    ]);
    expect(PARTY_IMPORT_COLUMNS).toHaveLength(19);
    expect(new Set(PARTY_IMPORT_COLUMNS).size).toBe(19);
    expect(PARTY_IMPORT_REQUIRED).toEqual(['legal_name', 'contact_name']);
    expect(PARTY_IMPORT_EXAMPLE).toHaveLength(19);
    expect(PARTY_IMPORT_EXAMPLE[0]).toBe('customer');
    expect(PARTY_IMPORT_EXAMPLE[18]).toBe('billing; work');
  });

  it('lists party types customer/vendor/partner and batch kinds customer/vendor/partner/party', () => {
    expect(PARTY_TYPES).toEqual(['customer', 'vendor', 'partner']);
    expect(PARTY_IMPORT_BATCH_KINDS).toEqual(['customer', 'vendor', 'partner', 'party']);
    expect(PARTY_IMPORT_KINDS).toEqual(PARTY_IMPORT_BATCH_KINDS);
  });

  it('keeps the limits: 2 MB and 2,000 rows', () => {
    expect(PARTY_IMPORT_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(PARTY_IMPORT_MAX_ROWS).toBe(2000);
  });

  it('refuses a row with an unknown key or a line before the first record', () => {
    const row = { line: 2, name: 'A', pan: null, status: 'valid', issues: [] };
    expect(PartyImportRowSchema.safeParse(row).success).toBe(true);
    expect(PartyImportRowSchema.safeParse({ ...row, extra: 1 }).success).toBe(false);
    expect(PartyImportRowSchema.safeParse({ ...row, line: 1 }).success).toBe(false);
  });

  it('carries Q-7 nearMatches, resolution and targetPartyId on a row, and validates the choice body', () => {
    const partyId = '11111111-1111-4111-8111-111111111111';
    const row = {
      line: 2,
      name: 'Acme',
      pan: null,
      status: 'valid',
      issues: [],
      nearMatches: [
        {
          partyId,
          code: 'PTY-2026-00001',
          legalName: 'Acme Pvt. Ltd.',
          panVatNo: null,
          roles: ['customer', 'vendor'],
          reason: 'similar_name',
        },
      ],
      resolution: 'attach',
      targetPartyId: partyId,
    };
    expect(PartyImportRowSchema.safeParse(row).success).toBe(true);
    expect(
      PartyImportRowSchema.safeParse({
        ...row,
        nearMatches: [{ ...row.nearMatches[0], reason: 'x' }],
      }).success,
    ).toBe(false);
    expect(ResolvePartyImportRowBodySchema.safeParse({ line: 2, resolution: 'new' }).success).toBe(
      true,
    );
    expect(
      ResolvePartyImportRowBodySchema.safeParse({ line: 2, resolution: 'attach' }).success,
    ).toBe(false);
    expect(
      ResolvePartyImportRowBodySchema.safeParse({
        line: 2,
        resolution: 'attach',
        targetPartyId: partyId,
      }).success,
    ).toBe(true);
  });
});

describe('partner role permissions', () => {
  it('adds partners.read and partners.write to the catalogue and grants them by role', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.founder['partners.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.founder['partners.write']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.sales['partners.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.sales['partners.write']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.procurement['partners.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.procurement['partners.write']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.management['partners.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.finance['partners.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.customer_user['partners.read']).toBeUndefined();
  });
});

describe('sales VAT register contract and grant', () => {
  it('is held by Finance and Accountant (and the Founder, who holds everything), not by Sales or Management', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.finance['vat.sales.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.accountant['vat.sales.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.founder['vat.sales.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.sales['vat.sales.read']).toBeUndefined();
    expect(DEFAULT_ROLE_PERMISSIONS.management['vat.sales.read']).toBeUndefined();
  });

  it('is separate from the purchase register grant, in both directions', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.procurement['payables.vat_register.read']).toBeUndefined();
    expect(DEFAULT_ROLE_PERMISSIONS.accountant['payables.vat_register.read']).toBe('all');
  });

  it('takes a valid period only, and keeps amounts as signed two-decimal text per currency', () => {
    expect(
      SalesVatRegisterQuerySchema.safeParse({ from: '2026-11-01', to: '2026-11-30' }).success,
    ).toBe(true);
    expect(
      SalesVatRegisterQuerySchema.safeParse({ from: '2026-11-30', to: '2026-11-01' }).success,
    ).toBe(false);
    expect(
      SalesVatRegisterQuerySchema.safeParse({ from: '2026-02-30', to: '2026-11-01' }).success,
    ).toBe(false);
    const nprTotal = {
      documents: 0,
      taxableAmount: '0.00',
      vatAmount: '0.00',
      exemptAmount: '0.00',
      zeroRatedAmount: '0.00',
      totalAmount: '0.00',
    };
    const empty = { from: '2026-11-01', to: '2026-11-30', rows: [], totals: [], nprTotal };
    expect(SalesVatRegisterSchema.safeParse(empty).success).toBe(true);
    // Two 16-digit rows add past 16 digits: the totals have their own, wider limit (FU11).
    const big = '12000000000000000.00';
    expect(
      SalesVatRegisterSchema.safeParse({
        ...empty,
        nprTotal: { ...nprTotal, documents: 2, totalAmount: big },
      }).success,
    ).toBe(true);
    const total = {
      currency: 'NPR',
      documents: 1,
      taxableAmount: '-1.00',
      vatAmount: '-0.13',
      exemptAmount: '0.00',
      zeroRatedAmount: '0.00',
      totalAmount: '-1.13',
    };
    expect(SalesVatRegisterSchema.safeParse({ ...empty, totals: [total] }).success).toBe(true);
    expect(
      SalesVatRegisterSchema.safeParse({ ...empty, totals: [{ ...total, vatAmount: '0.123' }] })
        .success,
    ).toBe(false);
    expect(
      SalesVatRegisterSchema.safeParse({ ...empty, totals: [{ ...total, currency: 'EUR' }] })
        .success,
    ).toBe(false);
    // The NPR filing total is required, and keeps two decimals.
    expect(SalesVatRegisterSchema.safeParse({ ...empty, nprTotal: undefined }).success).toBe(false);
    expect(
      SalesVatRegisterSchema.safeParse({ ...empty, nprTotal: { ...nprTotal, vatAmount: '0.123' } })
        .success,
    ).toBe(false);
  });
});
