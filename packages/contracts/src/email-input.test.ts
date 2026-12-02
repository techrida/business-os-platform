// A pasted email often carries a space or line break around it. Every email write input trims that before the check;
// characters inside the address are kept, and a blank optional email is refused exactly as an empty one is.
import { describe, expect, it } from 'vitest';

import {
  CompanyProfileInputSchema,
  CompanyProfileSchema,
  CreateContactBodySchema,
  EMPTY_COMPANY_PROFILE,
  EmailSchema,
  SETTINGS,
  documentSellerContact,
  InvitePortalCompanyUserBodySchema,
  LeadIngestBodySchema,
  VendorContactBodySchema,
} from './index.js';

const contact = { fullName: 'Sita Sharma', country: 'NP' };

describe('email write input', () => {
  it('trims surrounding whitespace before the check', () => {
    expect(EmailSchema.parse('  user@example.test ')).toBe('user@example.test');
    expect(EmailSchema.parse('\tuser@example.test\n')).toBe('user@example.test');
  });

  it('keeps characters inside the address, so an inner space is still refused', () => {
    expect(EmailSchema.safeParse(' us er@example.test ').success).toBe(false);
    expect(EmailSchema.parse(' User.Name+tag@Example.test ')).toBe('User.Name+tag@Example.test');
  });

  it('measures the length after trimming', () => {
    const address = `${'a'.repeat(241)}@example.test`;
    expect(address).toHaveLength(254);
    expect(EmailSchema.parse(`  ${address}  `)).toBe(address);
  });

  it('trims the email on customer contact, lead, vendor contact and portal invite bodies', () => {
    expect(CreateContactBodySchema.parse({ ...contact, email: ' sita@example.test ' }).email).toBe(
      'sita@example.test',
    );
    expect(
      LeadIngestBodySchema.parse({
        companyName: 'Acme',
        contactName: 'Sita',
        email: 'sita@example.test  ',
      }).email,
    ).toBe('sita@example.test');
    expect(
      VendorContactBodySchema.parse({ name: 'Sita', country: 'NP', email: ' sita@example.test' })
        .email,
    ).toBe('sita@example.test');
    expect(
      InvitePortalCompanyUserBodySchema.parse({
        givenName: 'Sita',
        familyName: 'Sharma',
        email: ' sita@example.test ',
        role: 'customer_user',
      }).email,
    ).toBe('sita@example.test');
  });

  it('trims the company profile email on save, and reads a stored profile as it is', () => {
    const padded = { ...EMPTY_COMPANY_PROFILE, email: ' accounts@example.test ' };
    expect(SETTINGS['entity.profile']).toBe(CompanyProfileInputSchema);
    expect(CompanyProfileInputSchema.parse(padded).email).toBe('accounts@example.test');
    // A stored row is not rewritten on read: a padded one stays invalid, so a document prints no contact block.
    expect(CompanyProfileSchema.safeParse(padded).success).toBe(false);
    expect(documentSellerContact(padded)).toBeNull();
  });

  it('refuses a blank optional email exactly as it refuses an empty one, and accepts it left out', () => {
    for (const email of ['', '   ', '\n']) {
      expect(CreateContactBodySchema.safeParse({ ...contact, email }).success).toBe(false);
      expect(CompanyProfileInputSchema.safeParse({ ...EMPTY_COMPANY_PROFILE, email }).success).toBe(
        false,
      );
    }
    expect(CreateContactBodySchema.parse(contact).email).toBeUndefined();
    expect(CompanyProfileInputSchema.parse(EMPTY_COMPANY_PROFILE).email).toBeNull();
  });
});
