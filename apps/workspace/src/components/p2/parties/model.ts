import {
  countryName,
  PARTY_ROLES,
  type PartyDto,
  type PartyKind,
  type PartyRole,
  type Permission,
} from '@bos/contracts';

export const ROLE_LABEL: Record<PartyRole, string> = {
  customer: 'Customer',
  vendor: 'Vendor',
  partner: 'Partner',
};

export const ROLE_TONE: Record<PartyRole, 'info' | 'success' | 'neutral'> = {
  customer: 'info',
  vendor: 'success',
  partner: 'neutral',
};

export const PARTY_KIND_LABEL: Record<PartyKind, string> = {
  company: 'Company',
  proprietor: 'Proprietor',
  foreign: 'Foreign',
};

export const ROLE_WRITE_PERMISSION: Record<PartyRole, Permission> = {
  customer: 'customer.write',
  vendor: 'vendor.write',
  partner: 'partners.write',
};

export const WRITE_PERMISSIONS: readonly Permission[] = PARTY_ROLES.map(
  (role) => ROLE_WRITE_PERMISSION[role],
);

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isGuid(value: string): boolean {
  return GUID.test(value);
}

/** Q-4: the legal form follows the country when it is left out. */
export function derivedKind(country: string): PartyKind {
  return country.trim().toUpperCase() === 'NP' ? 'company' : 'foreign';
}

/** Q-3: the default currency follows the country. */
export function derivedCurrency(country: string): 'NPR' | 'INR' | 'USD' {
  switch (country.trim().toUpperCase()) {
    case 'NP':
      return 'NPR';
    case 'IN':
      return 'INR';
    default:
      return 'USD';
  }
}

const NINE_DIGIT_PAN = /^[0-9]{9}$/;

/**
 * Q-6 visible gaps a list row can tell from its own fields: no address, or a Nepal party without a 9-digit PAN/VAT.
 * The list DTO carries no contacts, so a row with none is flagged on its detail page by the readiness warning.
 */
export function partyHasVisibleGaps(
  party: Pick<PartyDto, 'addressLine' | 'addressCity' | 'country' | 'panVatNo'>,
): boolean {
  const noAddress =
    party.addressLine === null ||
    party.addressCity === null ||
    party.addressLine.trim() === '' ||
    party.addressCity.trim() === '';
  const missingPan =
    party.country === 'NP' && (party.panVatNo === null || !NINE_DIGIT_PAN.test(party.panVatNo));
  return noAddress || missingPan;
}

/** The party's address as one line, or null when it has none. */
export function formatPartyAddress(
  party: Pick<PartyDto, 'addressLine' | 'addressCity' | 'country'>,
): string | null {
  if (party.addressLine === null || party.addressCity === null) return null;
  return `${party.addressLine}, ${party.addressCity}, ${countryName(party.country)}`;
}
