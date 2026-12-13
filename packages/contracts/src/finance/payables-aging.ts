// Payables aging, due list and vendor statement (names/finance/api.md 5.10). Queries are strict; DTOs are not,
// except the row and line objects the ledger marks strict.
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { CurrencySchema, DecimalString } from '../money.js';
import { PartyRefDtoSchema } from './common.js';

const id = z.guid();
const date = z.iso.date();

export const PayablesAgingQuerySchema = z.strictObject({
  asOf: date.optional(),
  vendorId: id.optional(),
  currency: CurrencySchema.optional(),
  projectId: id.optional(),
  export: z.literal('1').optional(),
});
export type PayablesAgingQuery = z.infer<typeof PayablesAgingQuerySchema>;

export const PayablesAgingBucketsSchema = z.object({
  current: DecimalString,
  d1_15: DecimalString,
  d16_30: DecimalString,
  d31_60: DecimalString,
  d61_90: DecimalString,
  d91_plus: DecimalString,
});
export type PayablesAgingBuckets = z.infer<typeof PayablesAgingBucketsSchema>;

export const PayablesAgingDtoSchema = z.object({
  asOf: date,
  rows: z.array(
    z.strictObject({
      vendor: PartyRefDtoSchema,
      currency: CurrencySchema,
      buckets: PayablesAgingBucketsSchema,
      totalOpen: DecimalString,
      advances: DecimalString,
      totalOpenNpr: DecimalString,
    }),
  ),
  totalsNpr: PayablesAgingBucketsSchema,
});
export type PayablesAgingDto = z.infer<typeof PayablesAgingDtoSchema>;

export const PayablesDueQuerySchema = z.strictObject({
  dueFrom: date.optional(),
  dueTo: date.optional(),
  currency: CurrencySchema.optional(),
  vendorId: id.optional(),
  projectId: id.optional(),
  ...limitOffset({ max: 100, fallback: 25 }),
});
export type PayablesDueQuery = z.infer<typeof PayablesDueQuerySchema>;

export const PayablesDueRowDtoSchema = z.object({
  openItemId: id,
  billId: id,
  billNumber: z.string(),
  vendor: PartyRefDtoSchema,
  dueDate: date,
  currency: CurrencySchema,
  outstanding: DecimalString,
  requested: DecimalString,
  payable: DecimalString,
  projectId: id.nullable(),
  onHold: z.boolean(),
});
export type PayablesDueRowDto = z.infer<typeof PayablesDueRowDtoSchema>;

export const VendorStatementQuerySchema = z.strictObject({
  from: date,
  to: date,
  export: z.literal('1').optional(),
});
export type VendorStatementQuery = z.infer<typeof VendorStatementQuerySchema>;

export const VENDOR_STATEMENT_LINE_KINDS = [
  'bill',
  'credit_note',
  'debit_note',
  'payment',
  'advance',
  'allocation',
] as const;
export type VendorStatementLineKind = (typeof VENDOR_STATEMENT_LINE_KINDS)[number];

/** One statement per currency: GET .../statement answers an array of these. */
export const VendorStatementDtoSchema = z.object({
  vendor: PartyRefDtoSchema,
  from: date,
  to: date,
  currency: CurrencySchema,
  opening: DecimalString,
  closing: DecimalString,
  advanceBalance: DecimalString,
  lines: z.array(
    z.strictObject({
      date: date,
      kind: z.enum(VENDOR_STATEMENT_LINE_KINDS),
      number: z.string().nullable(),
      debit: DecimalString,
      credit: DecimalString,
      balance: DecimalString,
    }),
  ),
});
export type VendorStatementDto = z.infer<typeof VendorStatementDtoSchema>;
