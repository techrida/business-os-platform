// Unified party vocabulary shared by the API, the workspace and the importer (v0.8.0). Plain constants only, so a
// client file can read them without pulling in zod.

/** The roles an organization may hold at once (`app.party_roles`). */
export const PARTY_ROLES = ['customer', 'vendor', 'partner'] as const;

/** The legal form of an organization (S-3): no `individual`; a sole proprietor is `proprietor`. */
export const PARTY_KINDS = ['company', 'proprietor', 'foreign'] as const;

/** Where a legacy code on a party came from (`app.party_aliases`). */
export const PARTY_ALIAS_KINDS = ['customer_number', 'vendor_code', 'legacy'] as const;

/** The Q-5 action-gate matrix: the actions whose readiness the API reports before acting. */
export const PARTY_ACTIONS = [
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
] as const;

/** The fields a readiness check may report as missing (Q-5). */
export const PARTY_READINESS_FIELDS = [
  'legal_name',
  'contact_name',
  'contact_email',
  'billing_contact_email',
  'address',
  'pan_vat_no',
  'contact_phone',
  'vendor_approved',
  'active_bank_account',
] as const;

/** Why an existing party is offered as a possible match for an import row (Q-7). */
export const PARTY_NEAR_MATCH_REASONS = ['same_pan', 'same_email_domain', 'similar_name'] as const;

/** What the importer does with a row: create a new party, or attach the role/contacts to an existing one (Q-7). */
export const PARTY_IMPORT_RESOLUTIONS = ['new', 'attach'] as const;
