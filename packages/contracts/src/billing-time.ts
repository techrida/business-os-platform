// Contracts for T&M billing (P7 C22): a project's agreed billing rates and the billable-time read. C23 adds the
// draft-from-time body and the time annex to this file. Rates are numeric(18,6) strings, money numeric(18,2) strings, never numbers.
import { z } from 'zod';

import { CurrencySchema, DecimalString, RateString } from './money.js';
import { TimeBudgetSchema } from './sales.js';
import { TaxCodeKindSchema } from './quotations.js';

const isoDate = z.iso.date();
const text = (max: number) => z.string().trim().min(1).max(max);
const expectedVersion = z.number().int().min(1);

/** An hourly rate: up to 6 decimals and above zero (`project_billing_rates_hourly_rate_check`). */
const HourlyRateString = RateString.refine((v) => Number(v) > 0, { message: 'must be above zero' });

/** `POST /v1/projects/:id/billing-rates` (Idempotency-Key header). `userId` null: the rate applies to anyone. */
export const AddBillingRateBodySchema = z.strictObject({
  userId: z.guid().nullable(),
  roleLabel: text(120).nullable(),
  currency: CurrencySchema,
  hourlyRate: HourlyRateString,
  effectiveFrom: isoDate,
});
export type AddBillingRateBody = z.infer<typeof AddBillingRateBodySchema>;

/** `POST /v1/projects/:id/billing-rates/:rateId/end` (Idempotency-Key header). The end date is inclusive. */
export const EndBillingRateBodySchema = z.strictObject({
  effectiveTo: isoDate,
  endReason: text(500),
  expectedVersion,
});
export type EndBillingRateBody = z.infer<typeof EndBillingRateBodySchema>;

export const BillingRateDtoSchema = z.object({
  id: z.guid(),
  userId: z.guid().nullable(),
  /** The person's display name; null when the rate applies to anyone. */
  personName: z.string().nullable(),
  roleLabel: z.string().nullable(),
  currency: CurrencySchema,
  hourlyRate: RateString,
  effectiveFrom: isoDate,
  effectiveTo: isoDate.nullable(),
  endReason: z.string().nullable(),
  version: z.number().int().min(1),
});
export type BillingRateDto = z.infer<typeof BillingRateDtoSchema>;

/** `GET /v1/projects/:id/billable-time?to=YYYY-MM-DD`: approved billable entries worked on or before `to`. */
export const BillableTimeQuerySchema = z.strictObject({ to: isoDate });
export type BillableTimeQuery = z.infer<typeof BillableTimeQuerySchema>;

/** Why an entry cannot be billed: no rate at all, or the only rate is in another currency than the order's. */
export const CANNOT_BILL_REASONS = ['no_rate', 'other_currency'] as const;
export const CannotBillReasonSchema = z.enum(CANNOT_BILL_REASONS);
export type CannotBillReason = z.infer<typeof CannotBillReasonSchema>;

/** Where a billed rate came from: the project's agreed rate, or the person's rate card frozen on the entry. */
export const BILLING_RATE_SOURCES = ['project_rate', 'rate_card'] as const;
export const BillingRateSourceSchema = z.enum(BILLING_RATE_SOURCES);
export type BillingRateSource = z.infer<typeof BillingRateSourceSchema>;

export const BillableTimeEntrySchema = z.object({
  id: z.guid(),
  workDate: isoDate,
  /** numeric(5,2) as stored, for example '4.00'. */
  hours: z.string(),
  description: z.string().nullable(),
});
export type BillableTimeEntry = z.infer<typeof BillableTimeEntrySchema>;

/** One person at one rate: the future invoice line. `amount` is the sum of each entry's round(hours * rate, 2). */
export const BillableTimeGroupSchema = z.object({
  userId: z.guid(),
  personName: z.string(),
  roleLabel: z.string().nullable(),
  rate: RateString,
  rateSource: BillingRateSourceSchema,
  hours: z.string(),
  amount: DecimalString,
  entries: z.array(BillableTimeEntrySchema),
});
export type BillableTimeGroup = z.infer<typeof BillableTimeGroupSchema>;

export const BillableTimeCannotBillSchema = z.object({
  entryId: z.guid(),
  personName: z.string(),
  workDate: isoDate,
  hours: z.string(),
  reason: CannotBillReasonSchema,
});
export type BillableTimeCannotBill = z.infer<typeof BillableTimeCannotBillSchema>;

/** The read. No cost figure of any kind is part of it, for any caller. */
export const BillableTimeDtoSchema = z.object({
  projectId: z.guid(),
  salesOrderId: z.guid(),
  currency: CurrencySchema,
  to: isoDate,
  groups: z.array(BillableTimeGroupSchema),
  cannotBill: z.array(BillableTimeCannotBillSchema),
  budget: TimeBudgetSchema,
  /** The sum of the groups' amounts. */
  total: DecimalString,
  /** P7 C23: `total` plus the order's VAT on it; what the budget line would lose if every group is billed. */
  totalWithTax: DecimalString.optional(),
  /** The effective tax period for a draft today. Absent when the order cannot be priced with one code. */
  tax: z
    .strictObject({ kind: TaxCodeKindSchema, rateBp: z.number().int().min(0).max(10000) })
    .optional(),
});
export type BillableTimeDto = z.infer<typeof BillableTimeDtoSchema>;

/** `POST /v1/invoices/drafts/from-time` (header Idempotency-Key). */
export const DraftInvoiceFromTimeBodySchema = z.strictObject({
  salesOrderId: z.guid(),
  periodEnd: isoDate,
  excludedEntryIds: z.array(z.guid()).max(500).default([]),
});
export type DraftInvoiceFromTimeBody = z.infer<typeof DraftInvoiceFromTimeBodySchema>;

export const DraftFromTimeResultSchema = z.object({ invoiceId: z.guid() });
export type DraftFromTimeResult = z.infer<typeof DraftFromTimeResultSchema>;

// The annex row schema lives in invoicing.ts, because sales.ts imports invoicing.ts and this file imports sales.ts:
// invoicing.ts importing this file would close a cycle.
export { InvoiceTimeAnnexRowSchema, type InvoiceTimeAnnexRow } from './invoicing.js';
