import type { CustomerDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  CONTACT_EMAIL_REQUIRED,
  EMPTY_CONTACT_VALUES,
  EMPTY_CUSTOMER_VALUES,
  normalizePhone,
  parseContact,
  parseCreateCustomer,
  parseUpdateCustomer,
  readEmailRows,
  readPhoneRows,
  valuesOfCustomer,
  type CustomerValues,
  type EmailRow,
  type PhoneRow,
} from './forms';

const valid: CustomerValues = {
  ...EMPTY_CUSTOMER_VALUES,
  legalName: '  Himalayan Construction Pvt. Ltd.  ',
  line: 'Balaju',
  city: 'Kathmandu',
  contactName: ' Sita Rai ',
};

const existing: CustomerDto = {
  id: '11111111-1111-4111-8111-111111111111',
  number: 'PTY-2082/83-00001',
  legalName: 'Himalayan Construction Pvt. Ltd.',
  website: null,
  panVatNo: '301234567',
  industry: 'Construction',
  relationship: 'prospect',
  ownerUserId: null,
  defaultCurrency: 'NPR',
  country: 'NP',
  address: { line: 'Balaju', city: 'Kathmandu' },
  mergedIntoId: null,
  version: 2,
  createdAt: '2026-11-08T05:45:00.000Z',
  updatedAt: '2026-11-08T05:45:00.000Z',
};

const nepal: PhoneRow = { country: 'NP', e164: '+9779812345678', isPrimary: true, index: 0 };
const us: PhoneRow = {
  country: 'US',
  e164: '+14155552671',
  label: 'work',
  isPrimary: false,
  index: 1,
};
const workEmail: EmailRow = {
  email: 'sita@himalayan.example',
  label: 'work',
  isPrimary: true,
  index: 0,
};
const billingEmail: EmailRow = {
  email: 'billing@himalayan.example',
  label: 'billing',
  isPrimary: false,
  index: 1,
};

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe('readPhoneRows', () => {
  it('reads the rows in order, leaves out blank ones and keeps each row its own index', () => {
    const f = form({
      'phones.2.number': '+14155552671',
      'phones.2.country': 'us',
      'phones.2.label': 'work',
      'phones.2.isPrimary': 'false',
      'phones.0.number': '+9779812345678',
      'phones.0.country': 'NP',
      'phones.0.label': '',
      'phones.0.isPrimary': 'true',
      'phones.1.number': '',
      'phones.1.country': 'NP',
      'phones.1.isPrimary': 'false',
      'other.0.number': '+9779800000000',
    });
    expect(readPhoneRows(f, 'phones')).toEqual([
      { country: 'NP', e164: '+9779812345678', isPrimary: true, index: 0 },
      { country: 'US', e164: '+14155552671', label: 'work', isPrimary: false, index: 2 },
    ]);
  });

  it('makes the first number primary when the primary row was left blank', () => {
    const f = form({
      'phones.0.number': '',
      'phones.0.country': 'NP',
      'phones.0.isPrimary': 'true',
      'phones.1.number': '+14155552671',
      'phones.1.country': 'US',
      'phones.1.isPrimary': 'false',
    });
    expect(readPhoneRows(f, 'phones')).toEqual([
      { country: 'US', e164: '+14155552671', isPrimary: true, index: 1 },
    ]);
  });

  it('reads nothing from a form without rows', () => {
    expect(readPhoneRows(form({ fullName: 'Sita' }), 'phones')).toEqual([]);
  });
});

describe('readEmailRows', () => {
  it('reads each posted row in order, leaves out blank ones and keeps its form index', () => {
    const f = form({
      'emails.2.email': ' Billing@Example.com ',
      'emails.2.label': 'Billing',
      'emails.2.isPrimary': 'false',
      'emails.0.email': '',
      'emails.0.label': 'work',
      'emails.0.isPrimary': 'true',
      'emails.1.email': 'sita@example.com',
      'emails.1.label': '',
      'emails.1.isPrimary': 'false',
      'other.0.email': 'other@example.com',
    });
    expect(readEmailRows(f, 'emails')).toEqual([
      { email: 'sita@example.com', isPrimary: true, index: 1 },
      { email: 'Billing@Example.com', label: 'billing', isPrimary: false, index: 2 },
    ]);
  });

  it('reads nothing when no email row posted an address', () => {
    expect(
      readEmailRows(form({ 'emails.0.email': '  ', 'emails.0.label': 'work' }), 'emails'),
    ).toEqual([]);
  });
});

describe('parseCreateCustomer', () => {
  it('builds the contract body: trimmed, blanks left out, country top level and upper case', () => {
    const out = parseCreateCustomer({ ...valid, country: ' np ', industry: '  ', panVatNo: '' });
    expect(out).toEqual({
      ok: true,
      kind: 'company',
      data: {
        legalName: 'Himalayan Construction Pvt. Ltd.',
        relationship: 'prospect',
        country: 'NP',
        address: { line: 'Balaju', city: 'Kathmandu' },
        contact: {
          fullName: 'Sita Rai',
          country: 'NP',
          phones: [],
          emails: [],
        },
      },
    });
  });

  it('sends the website and the kind chosen for the organization', () => {
    const out = parseCreateCustomer({
      ...valid,
      website: ' example.com ',
      kind: 'proprietor',
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.kind).toBe('proprietor');
    expect(out.data.website).toBe('https://example.com/');
  });

  it('derives the foreign kind from the country when kind is left blank', () => {
    const out = parseCreateCustomer({ ...valid, country: 'IN', kind: '' });
    expect(out.ok && out.kind).toBe('foreign');
  });

  it('refuses a kind that disagrees with the country', () => {
    const foreignInNepal = parseCreateCustomer({ ...valid, country: 'NP', kind: 'foreign' });
    expect(!foreignInNepal.ok && foreignInNepal.errors.kind).toMatch(/cannot have country Nepal/);
    const companyAbroad = parseCreateCustomer({ ...valid, country: 'IN', kind: 'company' });
    expect(!companyAbroad.ok && companyAbroad.errors.kind).toMatch(/outside Nepal is foreign/);
  });

  it('refuses an address without a country, on the country field', () => {
    const out = parseCreateCustomer({ ...valid, country: '' });
    expect(out).toEqual({ ok: false, errors: { country: "Choose the company's country." } });
  });

  it('refuses half an address and allows no address at all', () => {
    const half = parseCreateCustomer({ ...valid, city: '' });
    expect(!half.ok && half.errors.city).toMatch(/Enter the city too/);
    const halfLine = parseCreateCustomer({ ...valid, line: '' });
    expect(!halfLine.ok && halfLine.errors.line).toMatch(/Enter the street address too/);
    const none = parseCreateCustomer({ ...valid, line: '', city: '' });
    expect(none.ok).toBe(true);
    if (none.ok) expect(none.data.address).toBeUndefined();
  });

  it('refuses a bad website and says how to write one', () => {
    const out = parseCreateCustomer({ ...valid, website: 'ftp://example.com' });
    expect(!out.ok && out.errors.website).toBe(
      'Enter a website address like example.com or https://example.com.',
    );
  });

  it('refuses a Nepal customer whose PAN is not 9 digits, on the PAN field', () => {
    const out = parseCreateCustomer({ ...valid, country: 'NP', panVatNo: '30123456' });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.panVatNo).toMatch(/9 digits/);
  });

  it('saves a foreign customer with no PAN, and one with a foreign tax id', () => {
    const none = parseCreateCustomer({
      ...valid,
      country: 'IN',
      kind: 'foreign',
      panVatNo: '',
    });
    expect(none.ok).toBe(true);
    expect(none.ok && none.data).toMatchObject({ country: 'IN' });
    expect(none.ok && none.data.panVatNo).toBeUndefined();
    const foreign = parseCreateCustomer({
      ...valid,
      country: 'IN',
      kind: 'foreign',
      panVatNo: 'AAAPL1234C',
    });
    expect(foreign.ok && foreign.data.panVatNo).toBe('AAAPL1234C');
    const shortForeign = parseCreateCustomer({
      ...valid,
      country: 'IN',
      kind: 'foreign',
      panVatNo: '12 34',
    });
    expect(!shortForeign.ok && shortForeign.errors.panVatNo).toMatch(/5 to 20/);
  });

  it("sends the first contact's country, two phones and the email list intact", () => {
    const out = parseCreateCustomer(
      { ...valid, contactCountry: 'us', contactTitle: 'Director' },
      [nepal, us],
      [workEmail, billingEmail],
    );
    expect(out.ok && out.data.contact).toEqual({
      fullName: 'Sita Rai',
      country: 'US',
      title: 'Director',
      phones: [
        { country: 'NP', e164: '+9779812345678', isPrimary: true },
        { country: 'US', e164: '+14155552671', label: 'work', isPrimary: false },
      ],
      emails: [
        { email: 'sita@himalayan.example', label: 'work', isPrimary: true },
        { email: 'billing@himalayan.example', label: 'billing', isPrimary: false },
      ],
    });
  });

  it("puts a phone refusal on the row the form posted, by that row's own index", () => {
    const out = parseCreateCustomer(valid, [
      nepal,
      { country: 'NP', e164: '+14155552671', isPrimary: false, index: 3 },
    ]);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.phoneRows?.[3]).toMatch(/Nepal number starts with \+977\.$/);
    expect(out.errors.phoneRows?.slice(0, 3)).toEqual([undefined, undefined, undefined]);
  });

  it('needs the legal name and the first contact full name (Q-2), with no email required', () => {
    const out = parseCreateCustomer({ ...valid, legalName: ' ', contactName: '' });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.legalName).toMatch(/legal name/i);
    expect(out.errors.contactName).toMatch(/full name/i);
    expect(out.errors.emails).toBeUndefined();
  });

  it('puts a bad email on its row and the list-level rule on the list', () => {
    const bad = parseCreateCustomer(
      valid,
      [],
      [{ email: 'not-an-email', isPrimary: true, index: 0 }],
    );
    expect(!bad.ok && bad.errors.emailRows?.[0]).toMatch(/name@company.com/);
    const twoPrimaries = parseCreateCustomer(
      valid,
      [],
      [
        { email: 'sita@example.com', isPrimary: true, index: 0 },
        { email: 'billing@example.com', isPrimary: true, index: 1 },
      ],
    );
    expect(!twoPrimaries.ok && twoPrimaries.errors.emails).toMatch(/primary/i);
  });

  it('keeps the optional fields that are filled', () => {
    const out = parseCreateCustomer({
      ...valid,
      panVatNo: ' 301234567 ',
      industry: 'Hydropower',
      defaultCurrency: 'USD',
      relationship: 'active',
    });
    expect(out.ok && out.data).toMatchObject({
      panVatNo: '301234567',
      industry: 'Hydropower',
      defaultCurrency: 'USD',
      relationship: 'active',
    });
  });

  it('says what is missing in plain words', () => {
    const out = parseCreateCustomer({ ...EMPTY_CUSTOMER_VALUES, country: '' });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.legalName).toMatch(/legal name/i);
    expect(out.errors.country).toMatch(/country/i);
    expect(out.errors.contactName).toMatch(/full name/i);
    expect(JSON.stringify(out.errors)).not.toMatch(/too small|invalid/i);
  });

  it('refuses a country that is not on the list and over-long text with a friendly message', () => {
    const out = parseCreateCustomer({ ...valid, country: 'NEP', industry: 'x'.repeat(101) });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.country).toMatch(/from the list/);
    expect(out.errors.industry).toMatch(/100/);
  });

  it('refuses a relationship or currency that is not on the list', () => {
    const out = parseCreateCustomer({ ...valid, relationship: 'vip', defaultCurrency: 'EUR' });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.relationship).toBeDefined();
    expect(out.errors.defaultCurrency).toBeDefined();
  });
});

describe('parseUpdateCustomer', () => {
  const same = valuesOfCustomer(existing);

  it('turns a customer into form values and back with no change', () => {
    expect(same.country).toBe('NP');
    expect(same.kind).toBe('company');
    expect(same.line).toBe('Balaju');
    expect(same.defaultCurrency).toBe('NPR');
    expect(parseUpdateCustomer(same, existing)).toEqual({ ok: false, nothingChanged: true });
  });

  it('sends only what changed, with the version the person saw', () => {
    const out = parseUpdateCustomer({ ...same, industry: 'Hydropower' }, existing);
    expect(out).toEqual({ ok: true, data: { industry: 'Hydropower', expectedVersion: 2 } });
  });

  it('sends the whole address with the unchanged country when only the city changed', () => {
    // The API refuses an address without its country, so a city-only edit must carry the form's country.
    const out = parseUpdateCustomer({ ...same, city: 'Lalitpur' }, existing);
    expect(out).toEqual({
      ok: true,
      data: { country: 'NP', address: { line: 'Balaju', city: 'Lalitpur' }, expectedVersion: 2 },
    });
  });

  it('clears an address when both street and city are blank', () => {
    const out = parseUpdateCustomer({ ...same, line: '', city: '' }, existing);
    expect(out).toEqual({ ok: true, data: { address: null, expectedVersion: 2 } });
  });

  it('refuses half an address on an edit', () => {
    const out = parseUpdateCustomer({ ...same, line: '', city: 'Kathmandu' }, existing);
    expect(!out.ok && 'errors' in out && out.errors.line).toMatch(/street address too/);
  });

  it('sets a website, normalised, and clears one through the unified party', () => {
    const set = parseUpdateCustomer({ ...same, website: 'example.com' }, existing);
    expect(set).toEqual({
      ok: true,
      data: { website: 'https://example.com/', expectedVersion: 2 },
    });
    const bad = parseUpdateCustomer({ ...same, website: 'not a website' }, existing);
    expect(!bad.ok && 'errors' in bad && bad.errors.website).toMatch(/website address/);

    const withSite = { ...existing, website: 'https://example.com/' };
    const cleared = parseUpdateCustomer({ ...valuesOfCustomer(withSite), website: '' }, withSite);
    expect(cleared).toEqual({
      ok: true,
      data: { expectedVersion: 2 },
      party: { website: null },
    });
  });

  it('changes the kind through the unified party when the country stays the same', () => {
    const out = parseUpdateCustomer({ ...same, kind: 'proprietor' }, existing);
    expect(out).toEqual({
      ok: true,
      data: { expectedVersion: 2 },
      party: { kind: 'proprietor' },
    });
  });

  it('sends a new country on its own, and holds the kept PAN to the new country', () => {
    const foreign = { ...existing, country: 'IN' as const, panVatNo: 'AAAPL1234C' };
    const toNepal = parseUpdateCustomer({ ...valuesOfCustomer(foreign), country: 'NP' }, foreign);
    expect(!toNepal.ok && 'errors' in toNepal && toNepal.errors.panVatNo).toMatch(/9 digits/);
    const out = parseUpdateCustomer({ ...same, country: 'IN', kind: 'foreign' }, existing);
    expect(out).toEqual({ ok: true, data: { country: 'IN', expectedVersion: 2 } });
  });

  it('moves a foreign organization back to Nepal as a proprietor through both routes', () => {
    const foreign = { ...existing, country: 'IN' as const };
    const out = parseUpdateCustomer(
      { ...valuesOfCustomer(foreign, 'foreign'), country: 'NP', kind: 'proprietor' },
      foreign,
      'foreign',
    );
    expect(out).toEqual({
      ok: true,
      data: { country: 'NP', expectedVersion: 2 },
      party: { kind: 'proprietor' },
    });
  });

  it('keeps the stored kind when the edit does not change it', () => {
    const proprietor = valuesOfCustomer(existing, 'proprietor');
    expect(
      parseUpdateCustomer({ ...proprietor, industry: 'Retail' }, existing, 'proprietor'),
    ).toEqual({ ok: true, data: { industry: 'Retail', expectedVersion: 2 } });
  });

  it('refuses a kind that disagrees with the country on edit', () => {
    const out = parseUpdateCustomer({ ...same, kind: 'foreign' }, existing);
    expect(!out.ok && 'errors' in out && out.errors.kind).toMatch(/cannot have country Nepal/);
  });

  it('refuses an 8-digit PAN for a Nepal customer', () => {
    const out = parseUpdateCustomer({ ...same, panVatNo: '30123456' }, existing);
    expect(!out.ok && 'errors' in out && out.errors.panVatNo).toMatch(/9 digits/);
  });

  it('cannot clear PAN/VAT, industry or currency, and says so instead of ignoring the blank', () => {
    const out = parseUpdateCustomer(
      { ...same, panVatNo: '', industry: '', defaultCurrency: '' },
      existing,
    );
    expect(out.ok).toBe(false);
    if (out.ok || !('errors' in out)) return;
    expect(out.errors.panVatNo).toMatch(/cannot be cleared/i);
    expect(out.errors.industry).toMatch(/cannot be cleared/i);
    expect(out.errors.defaultCurrency).toMatch(/cannot be cleared/i);
  });

  it('allows a blank for a field that was already empty', () => {
    const bare = { ...existing, industry: null };
    const out = parseUpdateCustomer({ ...valuesOfCustomer(bare), city: 'Pokhara' }, bare);
    expect(out.ok).toBe(true);
  });

  it('refuses a cleared country', () => {
    const out = parseUpdateCustomer({ ...same, country: '' }, existing);
    expect(!out.ok && 'errors' in out && out.errors.country).toMatch(/country/i);
  });
});

describe('normalizePhone', () => {
  it('drops spaces, hyphens, dots and brackets but never adds a country code', () => {
    expect(normalizePhone('+977 (98) 1234-5678')).toBe('+9779812345678');
    expect(normalizePhone('9812345678')).toBe('9812345678');
  });
});

describe('parseContact', () => {
  const base = { ...EMPTY_CONTACT_VALUES, fullName: ' Sita Sharma ' };

  it('needs only a name and a country; the email list is optional (Q-2)', () => {
    expect(parseContact(base)).toEqual({
      ok: true,
      data: {
        fullName: 'Sita Sharma',
        country: 'NP',
        phones: [],
        emails: [],
        isPrimary: false,
        receivesBilling: false,
        receivesProcurement: false,
        portalContact: false,
      },
    });
  });

  it('sends the email list, labels and phone rows intact', () => {
    const out = parseContact(
      { ...base, country: 'in', isPrimary: true, receivesBilling: true },
      [nepal, us],
      [workEmail, billingEmail],
    );
    expect(out).toEqual({
      ok: true,
      data: {
        fullName: 'Sita Sharma',
        country: 'IN',
        isPrimary: true,
        receivesBilling: true,
        receivesProcurement: false,
        portalContact: false,
        phones: [
          { country: 'NP', e164: '+9779812345678', isPrimary: true },
          { country: 'US', e164: '+14155552671', label: 'work', isPrimary: false },
        ],
        emails: [
          { email: 'sita@himalayan.example', label: 'work', isPrimary: true },
          { email: 'billing@himalayan.example', label: 'billing', isPrimary: false },
        ],
      },
    });
  });

  it('needs an email only when asked (a portal contact must have one)', () => {
    const out = parseContact(base, [], [], { requireEmail: true });
    expect(!out.ok && out.errors.emails).toBe(CONTACT_EMAIL_REQUIRED);
    expect(parseContact(base, [], [workEmail], { requireEmail: true }).ok).toBe(true);
    expect(parseContact(base, [], [], { requireEmail: false }).ok).toBe(true);
  });

  it('keeps the other field errors when the required email is also missing', () => {
    const out = parseContact({ ...base, fullName: ' ' }, [], [], { requireEmail: true });
    expect(!out.ok && Object.keys(out.errors).sort()).toEqual(['emails', 'fullName']);
  });

  it('puts a bad email on its row', () => {
    const out = parseContact(base, [], [{ email: 'not-an-email', isPrimary: true, index: 0 }]);
    expect(!out.ok && out.errors.emailRows?.[0]).toMatch(/name@company.com/);
  });

  it('explains a number without its country code on its row, in plain words', () => {
    const out = parseContact(base, [
      { country: 'NP', e164: '9812345678', isPrimary: true, index: 0 },
    ]);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.phoneRows?.[0]).toMatch(/country code/i);
    expect(out.errors.phoneRows?.[0]).toContain('+9779812345678');
    expect(out.errors.phoneRows?.[0]).not.toMatch(/E\.164|regex|pattern/i);
  });

  it('says a number is listed twice on the second row', () => {
    const out = parseContact(base, [nepal, { ...nepal, isPrimary: false, index: 1 }]);
    expect(!out.ok && out.errors.phoneRows).toEqual([undefined, 'This number is already listed.']);
  });

  it('requires a name and a country', () => {
    const out = parseContact({ ...base, fullName: '   ', country: '' });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.fullName).toMatch(/name/i);
    expect(out.errors.country).toMatch(/country/i);
  });
});
