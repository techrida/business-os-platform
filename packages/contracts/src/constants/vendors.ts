// Moved from `vendors.ts` so client files can read them without the zod schemas; that file re-exports them.

export const VENDOR_STATUSES = [
  'draft',
  'pending_kyc',
  'under_review',
  'approved',
  'suspended',
  'blocked',
  'archived',
] as const;

export const VENDOR_KINDS = ['company', 'sole_proprietor', 'individual', 'foreign'] as const;
