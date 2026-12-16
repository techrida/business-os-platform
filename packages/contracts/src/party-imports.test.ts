import { describe, expect, it } from 'vitest';

import { DEFAULT_ROLE_PERMISSIONS } from './authz.js';
import {
  ContactDtoSchema,
  CreateContactBodySchema,
  CreateCustomerBodySchema,
  CustomerDtoSchema,
  UpdateCustomerBodySchema,
} from './crm.js';
import { formatEmailsCell, parseEmailsCell, PartyEmailsSchema } from './emails.js';
import { SalesVatRegisterQuerySchema, SalesVatRegisterSchema } from './invoicing.js';
import {
  PARTY_IMPORT_COLUMNS,
  PARTY_IMPORT_EXAMPLE,
  PARTY_IMPORT_KINDS,
  PARTY_IMPORT_MAX_BYTES,
  PARTY_IMPORT_MAX_ROWS,
  PARTY_IMPORT_REQUIRED,
  PartyImportRowSchema,
  checkPartyImportPlace,
  formatPhonesCell,
  parsePhonesCell,
} from './party-imports.js';
import { WebsiteSchema, normalizeWebsite } from './website.js';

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

  it('drops spaces, hyphens and brackets inside a number, takes plain E.164 and round-trips its cell', () => {
    const parsed = parsePhonesCell('+977 (1) 412-3456;+14155552671');
    expect(parsed.ok && parsed.phones.map((p) => [p.country, p.e164])).toEqual([
      ['NP', '+97714123456'],
      ['US', '+14155552671'],
    ]);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsePhonesCell(formatPhonesCell(parsed.phones))).toEqual(parsed);
    expect(parsePhonesCell(`'${PARTY_IMPORT_EXAMPLE[14]}`).ok).toBe(true);
  });

  it('refuses bad numbers, empty items, repeats and more than five numbers', () => {
    expect(parsePhonesCell('').ok).toBe(true);
    expect(parsePhonesCell('9812345678').ok).toBe(false);
    expect(parsePhonesCell('+977 98123x45678').ok).toBe(false);
    expect(parsePhonesCell('+977 9812345678;;+14155552671').ok).toBe(false);
    expect(parsePhonesCell('+977 9812345678; +9779812345678').ok).toBe(false);
    expect(parsePhonesCell('+999 1234567').ok).toBe(false);
    expect(parsePhonesCell('+977 123').ok).toBe(false);
    const six = ['1', '2', '3', '4', '5', '6'].map((d) => `+977981234567${d}`).join(';');
    expect(parsePhonesCell(six).ok).toBe(false);
  });
});

describe('emails cell (0985)', () => {
  it('reads semicolon-separated addresses, lower-cases and trims them, first primary', () => {
    expect(parseEmailsCell(' Accounts@Example.com ; sita@example.com ')).toEqual({
      ok: true,
      emails: [
        { email: 'accounts@example.com', isPrimary: true },
        { email: 'sita@example.com', isPrimary: false },
      ],
    });
    expect(parseEmailsCell('')).toEqual({ ok: true, emails: [] });
    const parsed = parseEmailsCell(`'a@b.co; C@D.co`);
    expect(parsed.ok && formatEmailsCell(parsed.emails)).toBe('a@b.co;c@d.co');
  });

  it('refuses an invalid address, empty item, repeat and more than five; keeps one primary', () => {
    expect(parseEmailsCell('not-an-email').ok).toBe(false);
    expect(parseEmailsCell('a@b.co;;c@d.co').ok).toBe(false);
    expect(parseEmailsCell('a@b.co; A@B.co').ok).toBe(false);
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => `${x}@example.com`).join(';');
    expect(parseEmailsCell(six).ok).toBe(false);
    expect(PartyEmailsSchema.safeParse([{ email: 'a@b.co', isPrimary: false }]).success).toBe(
      false,
    );
    expect(PartyEmailsSchema.safeParse([{ email: 'a@b.co', isPrimary: true }]).success).toBe(true);
  });

  it('keeps the legacy email scalar in sync with the emails list in contact contracts', () => {
    expect(
      CreateContactBodySchema.safeParse({
        fullName: 'Sita',
        country: 'NP',
        email: 'a@b.co',
        emails: [{ email: 'c@d.co', isPrimary: true }],
      }).success,
    ).toBe(false);
    const parsed = CreateContactBodySchema.parse({
      fullName: 'Sita',
      country: 'NP',
      emails: [
        { email: 'A@B.co', isPrimary: true },
        { email: 'c@d.co', isPrimary: false },
      ],
    });
    expect(parsed.emails?.[0]?.email).toBe('a@b.co');
    expect(
      ContactDtoSchema.parse({
        id: '11111111-1111-4111-8111-111111111111',
        customerId: '22222222-2222-4222-8222-222222222222',
        fullName: 'Sita',
        email: 'a@b.co',
        country: 'NP',
        phones: [],
        title: null,
        isPrimary: true,
        receivesBilling: false,
        removedAt: null,
        version: 1,
      }).emails,
    ).toEqual([]);
  });
});

describe('website contract (0985)', () => {
  it('normalises a bare domain and keeps http(s) URLs', () => {
    expect(normalizeWebsite('example.com')).toBe('https://example.com/');
    expect(normalizeWebsite('www.example.com/about')).toBe('https://www.example.com/about');
    expect(normalizeWebsite('http://example.com')).toBe('http://example.com/');
  });

  it('refuses other schemes, credentials, inner whitespace, formulas and over-long addresses', () => {
    for (const bad of [
      'javascript:alert(1)',
      'ftp://example.com',
      'mailto:hello@example.com',
      'https://user:pass@example.com',
      'exa mple.com',
      '=HYPERLINK("x")',
      'https://' + 'a'.repeat(300) + '.com',
    ])
      expect(WebsiteSchema.safeParse(bad).success, bad).toBe(false);
    expect(WebsiteSchema.safeParse(' example.com ').data).toBe('https://example.com/');
  });

  it('makes the customer address optional and country default NP, and exposes website/emails', () => {
    expect(UpdateCustomerBodySchema.safeParse({ expectedVersion: 1, address: null }).success).toBe(
      true,
    );
    expect(
      CreateCustomerBodySchema.safeParse({
        legalName: 'Acme',
        contact: { fullName: 'Sita', country: 'NP' },
      }).success,
    ).toBe(true);
    const customer = CustomerDtoSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      number: 'CUS-0001',
      legalName: 'Acme',
      panVatNo: null,
      industry: null,
      relationship: 'prospect',
      ownerUserId: null,
      defaultCurrency: null,
      country: 'NP',
      address: null,
      mergedIntoId: null,
      version: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(customer.website).toBeNull();
    expect(customer.address).toBeNull();
  });
});

describe('master import row place checks (0985)', () => {
  it('accepts the master example row and normalises its place, email, phone and label cells', () => {
    const checked = checkPartyImportPlace(exampleCells());
    expect(checked.issues).toEqual([]);
    expect(checked.values).toMatchObject({
      address_line: 'Thapathali Marg 12',
      address_city: 'Kathmandu',
      country: 'NP',
      contact_country: 'NP',
      contact_emails: 'accounts@example.com;sita@example.com',
      contact_phones: '+9779812345678;+97714123456',
      contact_phone_labels: 'mobile;landline',
    });
  });

  it('lets the whole address be left out, but not half of one', () => {
    const blank = { address_line: '', address_city: '' };
    expect(checkPartyImportPlace(exampleCells(blank)).issues).toEqual([]);
    expect(
      checkPartyImportPlace(exampleCells({ address_city: '' })).issues.map((i) => i.column),
    ).toEqual(['address_city']);
    expect(
      checkPartyImportPlace(exampleCells({ address_line: '' })).issues.map((i) => i.column),
    ).toEqual(['address_line']);
  });

  it('defaults country to NP and contact_country to country, then NP; refuses unknown codes', () => {
    const np = checkPartyImportPlace(exampleCells({ country: '', contact_country: '' }));
    expect(np.issues).toEqual([]);
    expect(np.values).toMatchObject({ country: 'NP', contact_country: 'NP' });
    const india = checkPartyImportPlace(exampleCells({ country: 'in', contact_country: '' }));
    expect(india.issues).toEqual([]);
    expect(india.values).toMatchObject({ country: 'IN', contact_country: 'IN' });
    const own = checkPartyImportPlace(exampleCells({ contact_country: 'us' }));
    expect(own.values.contact_country).toBe('US');
    for (const country of ['ZZ', 'Nepal'])
      expect(checkPartyImportPlace(exampleCells({ country })).issues.map((i) => i.column)).toEqual([
        'country',
      ]);
    for (const contact_country of ['ZZ', 'India'])
      expect(
        checkPartyImportPlace(exampleCells({ contact_country })).issues.map((i) => i.column),
      ).toEqual(['contact_country']);
  });

  it('accepts legacy aliases contact_email, contact_phone and address_country; reports bad emails/phones', () => {
    const legacy = exampleCells({ contact_email: 'Alias@Example.com', address_country: 'US' });
    delete legacy.contact_emails;
    delete legacy.country;
    const checked = checkPartyImportPlace(legacy);
    expect(checked.issues).toEqual([]);
    expect(checked.values.contact_emails).toBe('alias@example.com');
    expect(checked.values.country).toBe('US');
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
    const labels = (over: Record<string, string>) =>
      checkPartyImportPlace(exampleCells(over)).issues.map((i) => i.column);
    expect(labels({ contact_phone_labels: 'mobile' })).toEqual(['contact_phone_labels']);
    expect(labels({ contact_phone_labels: 'mobile; pager' })).toEqual(['contact_phone_labels']);
    expect(labels({ contact_phone_labels: 'mobile;' })).toEqual(['contact_phone_labels']);
    expect(labels({ contact_phones: '', contact_phone_labels: 'mobile' })).toEqual([
      'contact_phone_labels',
    ]);
    expect(
      checkPartyImportPlace(exampleCells({ contact_phone_labels: '' })).values.contact_phone_labels,
    ).toBe('');
  });
});

describe('master import template (2026-12-16 correction)', () => {
  it('is one 18-column master schema in exact order; only party_type and legal_name required', () => {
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
    ]);
    expect(PARTY_IMPORT_REQUIRED).toEqual(['party_type', 'legal_name']);
    expect(PARTY_IMPORT_EXAMPLE).toHaveLength(18);
    expect(PARTY_IMPORT_EXAMPLE[0]).toBe('customer');
    expect(new Set(PARTY_IMPORT_COLUMNS).size).toBe(18);
    expect(new Set(PARTY_IMPORT_KINDS)).toEqual(new Set(['customer', 'vendor', 'party']));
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
});

describe('sales VAT register contract and grant', () => {
  it('is held by Finance and Accountant (and the Founder), not by Sales or Management', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.finance['vat.sales.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.accountant['vat.sales.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.founder['vat.sales.read']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.sales['vat.sales.read']).toBeUndefined();
    expect(DEFAULT_ROLE_PERMISSIONS.management['vat.sales.read']).toBeUndefined();
  });

  it('takes a valid period and signed two-decimal totals', () => {
    expect(
      SalesVatRegisterQuerySchema.safeParse({ from: '2026-11-01', to: '2026-11-30' }).success,
    ).toBe(true);
    expect(
      SalesVatRegisterQuerySchema.safeParse({ from: '2026-11-30', to: '2026-11-01' }).success,
    ).toBe(false);
    const nprTotal = {
      documents: 1,
      taxableAmount: '0.00',
      vatAmount: '0.00',
      exemptAmount: '0.00',
      zeroRatedAmount: '0.00',
      totalAmount: '0.00',
    };
    const empty = { from: '2026-11-01', to: '2026-11-30', rows: [], totals: [], nprTotal };
    expect(SalesVatRegisterSchema.safeParse(empty).success).toBe(true);
    expect(
      SalesVatRegisterSchema.safeParse({ ...empty, nprTotal: { ...nprTotal, vatAmount: '0.123' } })
        .success,
    ).toBe(false);
  });
});
