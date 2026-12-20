import { describe, expect, it } from 'vitest';

import {
  chooseBillingEmail,
  contactHasEmail,
  currencyForCountry,
  emailDomainOf,
  escapeLike,
  isNineDigitPan,
  kindCountryProblem,
  kindForCountry,
  nextPartyUpdatedAt,
  normalizePan,
  normalizePartyName,
  panMatchKey,
  partyVersion,
  sortPartyRoles,
} from './parties.normalize';

describe('party name and code normalisation', () => {
  it('reduces a name to its identifying words, dropping form words and punctuation', () => {
    expect(normalizePartyName('Himalayan Construction Pvt. Ltd.')).toBe('himalayan construction');
    expect(normalizePartyName('  HIMALAYAN   CONSTRUCTION PRIVATE LIMITED ')).toBe(
      'himalayan construction',
    );
    expect(normalizePartyName('Acme & Co. (P) Ltd')).toBe('acme');
    expect(normalizePartyName('Ltd')).toBe('ltd');
  });

  it('normalises PAN/VAT and builds the comparison key', () => {
    expect(normalizePan('  12-3456 ')).toBe('12-3456');
    expect(panMatchKey(' 123-456 789 ')).toBe('123456789');
    expect(panMatchKey(' - ')).toBeNull();
    expect(isNineDigitPan('123456789')).toBe(true);
    expect(isNineDigitPan('12345678')).toBe(false);
    expect(isNineDigitPan(null)).toBe(false);
  });

  it('escapes LIKE metacharacters', () => {
    expect(escapeLike('50%_x\\y')).toBe('50\\%\\_x\\\\y');
  });

  it('derives the Q-3 currency and Q-4 kind from the country', () => {
    expect(currencyForCountry('NP')).toBe('NPR');
    expect(currencyForCountry('IN')).toBe('INR');
    expect(currencyForCountry('US')).toBe('USD');
    expect(kindForCountry('NP')).toBe('company');
    expect(kindForCountry('IN')).toBe('foreign');
    expect(kindCountryProblem('foreign', 'NP')).toMatch(/cannot have country NP/);
    expect(kindCountryProblem('company', 'IN')).toMatch(/must have kind foreign/);
    expect(kindCountryProblem('foreign', 'IN')).toBeNull();
    expect(kindCountryProblem('proprietor', 'NP')).toBeNull();
  });
});

describe('party version adapter and billing email choice', () => {
  const created = new Date('2026-12-01T10:00:00.000Z');

  it('exposes version 1 at create and moves forward on update', () => {
    expect(partyVersion({ createdAt: created, updatedAt: created })).toBe(1);
    expect(partyVersion({ createdAt: created, updatedAt: new Date(created.getTime() + 500) })).toBe(
      501,
    );
    const next = nextPartyUpdatedAt(created, created);
    expect(next.getTime()).toBe(created.getTime() + 1);
    expect(partyVersion({ createdAt: created, updatedAt: next })).toBe(2);
    const later = new Date(created.getTime() + 60_000);
    expect(nextPartyUpdatedAt(created, later)).toEqual(later);
  });

  it('extracts an email domain or null', () => {
    expect(emailDomainOf('A@Example.COM')).toBe('example.com');
    expect(emailDomainOf('nope')).toBeNull();
    expect(emailDomainOf('@example.com')).toBeNull();
    expect(emailDomainOf('user@')).toBeNull();
  });

  it('chooses a billing-labelled email first, then the primary, then the scalar', () => {
    const emails = [
      { email: 'primary@example.com', label: 'work' as const, isPrimary: true },
      { email: 'billing@example.com', label: 'billing' as const, isPrimary: false },
    ];
    expect(chooseBillingEmail({ emailNorm: 'primary@example.com' }, emails)).toBe(
      'billing@example.com',
    );
    expect(
      chooseBillingEmail({ emailNorm: 'primary@example.com' }, [
        { email: 'primary@example.com', label: 'work' as const, isPrimary: true },
      ]),
    ).toBe('primary@example.com');
    expect(chooseBillingEmail({ emailNorm: 'scalar@example.com' }, [])).toBe('scalar@example.com');
    expect(chooseBillingEmail({ emailNorm: null }, [])).toBeNull();
    expect(contactHasEmail({ emailNorm: null, emails: [{ email: 'x@y.co' }] })).toBe(true);
    expect(contactHasEmail({ emailNorm: null, emails: [] })).toBe(false);
  });

  it('sorts roles canonically and drops duplicates/unknown values', () => {
    expect(sortPartyRoles(['partner', 'customer', 'vendor', 'customer'])).toEqual([
      'customer',
      'vendor',
      'partner',
    ]);
    expect(sortPartyRoles([])).toEqual([]);
  });
});
