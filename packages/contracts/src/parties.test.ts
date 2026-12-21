import { describe, expect, it } from 'vitest';

import { EmailSchema, emailInput } from './crm.js';
import {
  EMAIL_LABELS,
  MAX_PARTY_EMAILS,
  emailInput as emailInputFromEmails,
  EmailSchema as EmailSchemaFromEmails,
  PartyEmailsSchema,
  formatEmailsCell,
  parseEmailsCell,
} from './emails.js';
import {
  PARTY_ACTIONS,
  PARTY_ALIAS_KINDS,
  PARTY_IMPORT_RESOLUTIONS,
  PARTY_KINDS,
  PARTY_NEAR_MATCH_REASONS,
  PARTY_READINESS_FIELDS,
  PARTY_ROLES,
  PartyContactDtoSchema,
  PartyDtoSchema,
  PartyNearMatchSchema,
  PartyReadinessDtoSchema,
  AddPartyRoleBodySchema,
  CreatePartyBodySchema,
  CreatePartyContactBodySchema,
  UpdatePartyBodySchema,
  UpdatePartyContactBodySchema,
} from './parties.js';
import { VENDOR_KINDS } from './constants/vendors.js';
import { WebsiteSchema, normalizeWebsite } from './website.js';

const PARTY_ID = '11111111-1111-4111-8111-111111111111';
const CONTACT_ID = '22222222-2222-4222-8222-222222222222';
const AT = '2026-12-01T10:00:00.000+05:45';

describe('unified party vocabulary (S-2, S-3, R-2)', () => {
  it('lands PARTY_ROLES and one shared kind enum (no individual, no sole_proprietor)', () => {
    expect(PARTY_ROLES).toEqual(['customer', 'vendor', 'partner']);
    expect(PARTY_KINDS).toEqual(['company', 'proprietor', 'foreign']);
    expect(VENDOR_KINDS).toBe(PARTY_KINDS);
    expect(PARTY_ALIAS_KINDS).toEqual(['customer_number', 'vendor_code', 'legacy']);
  });

  it('declares the Q-5 actions, readiness fields and Q-7 match vocabulary', () => {
    expect(PARTY_ACTIONS).toEqual([
      'create',
      'send_quotation',
      'issue_tax_invoice',
      'email_invoice',
      'invite_to_portal',
      'submit_verification',
      'approve_verification',
      'raise_po',
      'record_bill',
      'pay_out',
    ]);
    expect(PARTY_READINESS_FIELDS).toEqual([
      'legal_name',
      'contact_name',
      'contact_email',
      'billing_contact_email',
      'address',
      'pan_vat_no',
      'contact_phone',
      'vendor_approved',
      'active_bank_account',
    ]);
    expect(PARTY_NEAR_MATCH_REASONS).toEqual(['same_pan', 'same_email_domain', 'similar_name']);
    expect(PARTY_IMPORT_RESOLUTIONS).toEqual(['new', 'attach']);
  });
});

describe('emails contract', () => {
  it('exports the four labels, the cap of five and the shared EmailSchema through crm', () => {
    expect(EMAIL_LABELS).toEqual(['work', 'personal', 'billing', 'other']);
    expect(MAX_PARTY_EMAILS).toBe(5);
    expect(EmailSchema).toBe(EmailSchemaFromEmails);
    expect(emailInput).toBe(emailInputFromEmails);
    expect(EmailSchema.parse('  user@example.test ')).toBe('user@example.test');
  });

  it('normalises an emails cell and round-trips it', () => {
    const parsed = parseEmailsCell(' Accounts@Example.com ; sita@example.com ');
    expect(parsed).toEqual({
      ok: true,
      emails: [
        { email: 'accounts@example.com', isPrimary: true },
        { email: 'sita@example.com', isPrimary: false },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.message);
    expect(formatEmailsCell(parsed.emails)).toBe('accounts@example.com;sita@example.com');
    expect(parseEmailsCell('')).toEqual({ ok: true, emails: [] });
    expect(parseEmailsCell('not-an-email').ok).toBe(false);
    expect(parseEmailsCell('a@b.co;;c@d.co').ok).toBe(false);
    expect(parseEmailsCell('a@b.co; A@B.co').ok).toBe(false);
  });

  it('accepts a list of emails with one primary and refuses repeats or two primaries', () => {
    expect(
      PartyEmailsSchema.parse([
        { email: ' A@B.co ', isPrimary: true, label: 'billing' },
        { email: 'c@d.co', isPrimary: false, label: null },
      ]),
    ).toEqual([
      { email: 'a@b.co', isPrimary: true, label: 'billing' },
      { email: 'c@d.co', isPrimary: false, label: null },
    ]);
    expect(PartyEmailsSchema.safeParse([{ email: 'a@b.co', isPrimary: false }]).success).toBe(
      false,
    );
    expect(
      PartyEmailsSchema.safeParse([
        { email: 'a@b.co', isPrimary: true },
        { email: 'b@b.co', isPrimary: true },
      ]).success,
    ).toBe(false);
    expect(
      PartyEmailsSchema.safeParse([
        { email: 'a@b.co', isPrimary: true },
        { email: 'a@b.co', isPrimary: false },
      ]).success,
    ).toBe(false);
  });
});

describe('website contract', () => {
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
      expect(normalizeWebsite(bad), bad).toBeNull();
    expect(WebsiteSchema.safeParse(' example.com ').data).toBe('https://example.com/');
    expect(WebsiteSchema.safeParse('javascript:alert(1)').success).toBe(false);
  });
});

describe('unified party DTO and bodies', () => {
  const contact = {
    id: CONTACT_ID,
    partyId: PARTY_ID,
    fullName: 'Sita Sharma',
    title: 'Accounts Manager',
    email: 'accounts@example.com',
    emails: [
      { email: 'accounts@example.com', isPrimary: true, label: 'billing' },
      { email: 'sita@example.com', isPrimary: false, label: 'work' },
    ],
    country: 'NP',
    phones: [
      { country: 'NP', e164: '+9779812345678', label: 'mobile', isPrimary: true },
      { country: 'NP', e164: '+97714123456', label: 'landline', isPrimary: false },
    ],
    isPrimary: true,
    receivesBilling: true,
    receivesProcurement: false,
    portalContact: true,
    removedAt: null,
    version: 1,
  };

  it('round-trips a party with roles, aliases, nullable address, website and contact flags', () => {
    const party = {
      id: PARTY_ID,
      code: 'PTY-2026-00001',
      legalName: 'Himalayan Traders Pvt. Ltd.',
      website: null,
      panVatNo: '123456789',
      industry: 'Retail',
      kind: 'proprietor',
      vatRegistered: true,
      addressLine: null,
      addressCity: null,
      country: 'NP',
      defaultCurrency: 'NPR',
      roles: ['customer', 'vendor', 'partner'],
      aliases: [
        { id: PARTY_ID, partyId: PARTY_ID, code: 'CUS-2082/83-00001', kind: 'customer_number' },
        { id: CONTACT_ID, partyId: PARTY_ID, code: 'VEN-legacy', kind: 'vendor_code' },
      ],
      contacts: [contact],
      version: 1,
      createdAt: AT,
      updatedAt: AT,
    };
    const parsed = PartyDtoSchema.parse(party);
    expect(parsed.roles).toEqual(['customer', 'vendor', 'partner']);
    expect(parsed.aliases.map((a) => a.kind)).toEqual(['customer_number', 'vendor_code']);
    expect(parsed.addressLine).toBeNull();
    expect(parsed.contacts?.[0]).toMatchObject({
      receivesBilling: true,
      receivesProcurement: false,
      portalContact: true,
    });
    expect(PartyDtoSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it('refuses an individual kind, a foreign/company mismatch is left to the gate, and unknown roles', () => {
    const base = {
      legalName: 'Acme',
      roles: ['customer'],
      contact: { fullName: 'Sita' },
    };
    expect(CreatePartyBodySchema.parse(base).country).toBe('NP');
    expect(CreatePartyBodySchema.parse(base).vatRegistered).toBe(false);
    expect(CreatePartyBodySchema.safeParse({ ...base, kind: 'individual' }).success).toBe(false);
    expect(CreatePartyBodySchema.safeParse({ ...base, roles: ['supplier'] }).success).toBe(false);
    expect(CreatePartyBodySchema.safeParse({ ...base, roles: [] }).success).toBe(false);
    expect(
      CreatePartyBodySchema.safeParse({ ...base, roles: ['customer', 'vendor', 'partner'] })
        .success,
    ).toBe(true);
    expect(
      CreatePartyBodySchema.safeParse({
        ...base,
        addressLine: 'Durbar Marg 1',
        addressCity: 'Kathmandu',
      }).success,
    ).toBe(true);
    expect(CreatePartyBodySchema.safeParse({ ...base, addressLine: 'Durbar Marg 1' }).success).toBe(
      false,
    );
  });

  it('lets an update move roles/identity fields with an expectedVersion and paired address', () => {
    expect(
      UpdatePartyBodySchema.safeParse({
        expectedVersion: 1,
        website: 'example.com',
        addressLine: null,
        addressCity: null,
      }).success,
    ).toBe(true);
    expect(
      UpdatePartyBodySchema.safeParse({ expectedVersion: 1, addressLine: 'Durbar Marg 1' }).success,
    ).toBe(false);
    expect(UpdatePartyBodySchema.safeParse({ website: 'example.com' }).success).toBe(false);
    expect(AddPartyRoleBodySchema.safeParse({ role: 'partner' }).success).toBe(true);
    expect(AddPartyRoleBodySchema.safeParse({ role: 'supplier' }).success).toBe(false);
  });

  it('defaults the contact use flags to false and keeps legacy email aligned with emails', () => {
    const parsed = CreatePartyContactBodySchema.parse({ fullName: 'Ravi' });
    expect(parsed).toMatchObject({
      country: 'NP',
      phones: [],
      receivesBilling: false,
      receivesProcurement: false,
      portalContact: false,
      isPrimary: false,
    });
    expect(
      CreatePartyContactBodySchema.safeParse({
        fullName: 'Ravi',
        email: 'a@b.co',
        emails: [{ email: 'c@d.co', isPrimary: true }],
      }).success,
    ).toBe(false);
    expect(
      CreatePartyContactBodySchema.safeParse({
        fullName: 'Ravi',
        emails: [
          { email: 'A@B.co', isPrimary: true, label: 'billing' },
          { email: 'c@d.co', isPrimary: false, label: 'work' },
        ],
        receivesBilling: true,
        portalContact: true,
      }).success,
    ).toBe(true);
    expect(
      UpdatePartyContactBodySchema.safeParse({ expectedVersion: 1, receivesProcurement: true })
        .success,
    ).toBe(true);
    expect(UpdatePartyContactBodySchema.safeParse({}).success).toBe(false);
    expect(PartyContactDtoSchema.safeParse(contact).success).toBe(true);
  });
});

describe('Q-5 readiness and Q-7 near matches', () => {
  it('represents a missing-field readiness result per action', () => {
    const dto = {
      partyId: PARTY_ID,
      action: 'issue_tax_invoice',
      ready: false,
      issues: [
        { field: 'address', message: 'Add the party address before issuing a tax invoice' },
        { field: 'pan_vat_no', message: 'A domestic buyer needs a 9-digit PAN or VAT number' },
      ],
    };
    expect(PartyReadinessDtoSchema.safeParse(dto).success).toBe(true);
    expect(PartyReadinessDtoSchema.safeParse({ ...dto, action: 'send_invoice' }).success).toBe(
      false,
    );
    expect(
      PartyReadinessDtoSchema.safeParse({
        ...dto,
        issues: [{ field: 'email', message: 'unknown field' }],
      }).success,
    ).toBe(false);
    expect(
      PartyReadinessDtoSchema.safeParse({ ...dto, partyId: null, ready: true, issues: [] }).success,
    ).toBe(true);
  });

  it('lists near-match parties with a reason and the user resolution', () => {
    expect(
      PartyNearMatchSchema.safeParse({
        partyId: PARTY_ID,
        code: 'PTY-2026-00001',
        legalName: 'Acme Pvt. Ltd.',
        panVatNo: '123456789',
        roles: ['customer', 'vendor'],
        reason: 'same_pan',
      }).success,
    ).toBe(true);
  });
});
