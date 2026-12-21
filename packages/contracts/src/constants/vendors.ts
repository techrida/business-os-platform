// Moved from `vendors.ts` so client files can read them without the zod schemas; that file re-exports them.
import { PARTY_KINDS } from './parties.js';

export const VENDOR_STATUSES = [
  'draft',
  'pending_kyc',
  'under_review',
  'approved',
  'suspended',
  'blocked',
  'archived',
] as const;

/** Vendors share the unified party kinds (S-3): no `individual`; a sole proprietor is `proprietor`. */
export const VENDOR_KINDS = PARTY_KINDS;
