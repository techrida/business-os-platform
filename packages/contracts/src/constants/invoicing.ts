// Moved from `invoicing.ts` so client files can read them without the zod schemas; that file re-exports them.

export const INVOICE_KINDS = ['tax_invoice', 'proforma', 'credit_note', 'debit_note'] as const;

export const INVOICE_STATUSES = [
  'draft',
  'submitted',
  'returned',
  'approved',
  'issued',
  'discarded',
] as const;

/**
 * The derived state of one invoice, from its allocations, credit notes and due date. These are values
 * of a computed status, not stored columns. `settlementOf` in money-rules produces them.
 */
export const SETTLEMENT_STATUSES = [
  'unpaid',
  'partly_paid',
  'paid',
  'overdue',
  'credited',
] as const;
