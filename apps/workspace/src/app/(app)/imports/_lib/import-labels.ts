import type {
  PartyImportResolution,
  PartyImportRow,
  PartyImportRowStatus,
  PartyKind,
  PartyNearMatchReason,
  PartyType,
} from '@bos/contracts';

export const STATUS_LABEL: Record<PartyImportRowStatus, string> = {
  valid: 'Ready to import',
  created: 'Created',
  duplicate: 'Already exists',
  error: 'Needs fixing',
};

export const PARTY_TYPE_LABELS: Record<PartyType, string> = {
  customer: 'Customer',
  vendor: 'Vendor',
  partner: 'Partner',
};

export const PARTY_KIND_LABELS: Record<PartyKind, string> = {
  company: 'Company',
  proprietor: 'Proprietor',
  foreign: 'Foreign',
};

export const NEAR_MATCH_REASON_LABELS: Record<PartyNearMatchReason, string> = {
  same_pan: 'Same PAN/VAT',
  same_email_domain: 'Same email domain',
  similar_name: 'Similar name',
};

export const RESOLUTION_LABELS: Record<PartyImportResolution, string> = {
  new: 'Create a new organization',
  attach: 'Attach this role and its contacts to the existing organization',
};

/** The value of a row's Q-7 choice control: `new` or `attach:<partyId>`. */
export function choiceValue(row: Pick<PartyImportRow, 'resolution' | 'targetPartyId'>): string {
  return row.resolution === 'attach' && row.targetPartyId !== undefined
    ? `attach:${row.targetPartyId}`
    : 'new';
}
