// Pure helpers for the unified party kernel. Kept free of Nest and the database so the normalisation,
// default-derivation and version rules can be unit-tested without Postgres.
import {
  type CountryCode,
  type PartyKind,
  type PartyEmail,
  type PartyRole,
  PARTY_ROLES,
} from '@bos/contracts';

/** Company-form words that say what kind of company it is, not which one. Mirrors customers.normalize.ts. */
const FORM_WORDS = new Set([
  'pvt',
  'ltd',
  'private',
  'limited',
  'co',
  'company',
  'inc',
  'llc',
  'प्रा',
  'लि',
]);

/**
 * A name reduced to what identifies the organization: lower case, no punctuation, company-form words dropped.
 * A name that is only form words keeps them.
 */
export function normalizePartyName(name: string): string {
  const words = name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\(\s*p\s*\)/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w !== '');
  const kept = words.filter((w) => !FORM_WORDS.has(w));
  return (kept.length > 0 ? kept : words).join(' ');
}

/** A PAN/VAT number as stored: trimmed and upper-case. */
export function normalizePan(value: string): string {
  return value.trim().toUpperCase();
}

/** The PAN/VAT comparison key: no spaces or hyphens, upper-case, or null when nothing is left. */
export function panMatchKey(value: string): string | null {
  const cleaned = value.replace(/[\s-]+/g, '').toUpperCase();
  return cleaned === '' ? null : cleaned;
}

/** Escapes `\`, `%` and `_` so user text matches literally inside a LIKE pattern. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Q-3: the default currency derived from the party's country. */
export function currencyForCountry(country: string): 'NPR' | 'INR' | 'USD' {
  if (country === 'NP') return 'NPR';
  if (country === 'IN') return 'INR';
  return 'USD';
}

/** Q-4: the legal form derived from the country when kind was left blank. */
export function kindForCountry(country: string): PartyKind {
  return country !== 'NP' ? 'foreign' : 'company';
}

/** Q-4: why kind and country disagree, or null when they agree. */
export function kindCountryProblem(kind: PartyKind, country: string): string | null {
  if (kind === 'foreign' && country === 'NP') {
    return 'a foreign party cannot have country NP';
  }
  if (kind !== 'foreign' && country !== 'NP') {
    return 'a party outside Nepal must have kind foreign';
  }
  return null;
}

/** A Nepal PAN/VAT is exactly nine digits. */
export function isNineDigitPan(pan: string | null | undefined): boolean {
  return typeof pan === 'string' && /^[0-9]{9}$/.test(pan.trim());
}

/**
 * The optimistic-lock version the API exposes for a party. `app.parties` has no version column (0981), so the
 * version is derived from the time between creation and the last change: 1 right after create, then it only moves
 * forward because every update bumps `updated_at` by at least one millisecond.
 */
export function partyVersion(row: { createdAt: Date; updatedAt: Date }): number {
  const delta = row.updatedAt.getTime() - row.createdAt.getTime();
  return 1 + (Number.isFinite(delta) && delta > 0 ? Math.floor(delta) : 0);
}

/** The next `updated_at` of a party, far enough ahead of the previous one that the derived version changes. */
export function nextPartyUpdatedAt(previous: Date, now: Date): Date {
  return new Date(Math.max(now.getTime(), previous.getTime() + 1));
}

/** The domain part of an email address, lower-case, or null when it has none. */
export function emailDomainOf(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return domain === '' ? null : domain;
}

/**
 * I-1: the address a billing contact is mailed at: its billing-labelled email when it has one, else its primary
 * email, else the scalar `email_norm`. Null when the contact has no email at all.
 */
export function chooseBillingEmail(
  contact: { emailNorm: string | null },
  emails: readonly Pick<PartyEmail, 'email' | 'label' | 'isPrimary'>[],
): string | null {
  const billing = emails.find((email) => email.label === 'billing');
  if (billing !== undefined) return billing.email;
  const primary = emails.find((email) => email.isPrimary);
  if (primary !== undefined) return primary.email;
  return contact.emailNorm === null || contact.emailNorm === '' ? null : contact.emailNorm;
}

/** Whether a contact has any email address (scalar or child row). */
export function contactHasEmail(contact: {
  emailNorm: string | null;
  emails: readonly Pick<PartyEmail, 'email'>[];
}): boolean {
  return (
    (contact.emailNorm !== null && contact.emailNorm !== '') ||
    contact.emails.some((email) => email.email !== '')
  );
}

/** The roles in canonical order (customer, vendor, partner) without duplicates. */
export function sortPartyRoles(roles: readonly string[]): PartyRole[] {
  const known = new Set<PartyRole>(PARTY_ROLES);
  return [...new Set(roles)]
    .filter((role): role is PartyRole => known.has(role as PartyRole))
    .sort((a, b) => PARTY_ROLES.indexOf(a) - PARTY_ROLES.indexOf(b));
}

/** A stored ISO country column as the contract type (the database CHECK keeps the shape). */
export function storedCountry(code: string): CountryCode {
  return code as CountryCode;
}
