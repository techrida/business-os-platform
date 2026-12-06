// Moved from `crm.ts` so client files can read them without the zod schemas; that file re-exports them.

export const CUSTOMER_RELATIONSHIPS = ['prospect', 'active', 'inactive'] as const;

/** "Engaged" and "Prospect" are not stages: Prospect is New, and Engaged was dropped (A2 C4). */
export const LEAD_STAGES = [
  'new',
  'contacted',
  'qualified',
  'converted',
  'lost',
  'on_hold',
] as const;

export const OPPORTUNITY_STAGES = [
  'qualified',
  'requirement_received',
  'proposal_sent',
  'quotation_sent',
  'negotiation',
  'won',
  'lost',
  'on_hold',
] as const;

/** An activity hangs off exactly one of these records. */
export const ACTIVITY_SUBJECT_KEYS = [
  'leadId',
  'opportunityId',
  'customerId',
  'contactId',
  'quotationId',
] as const;

export const VERIFICATION_STATUSES = [
  'draft',
  'submitted',
  'approved',
  'rejected',
  'expired',
  /** Closed because its party was discarded before KYB finished (PROD-U39). Terminal; the files stay. */
  'withdrawn',
] as const;
