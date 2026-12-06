// The posting event every lane sends to LedgerService.recordPosting (P7 unit F01). Amounts are positive decimal
// strings; the posting rules (F06) decide debit or credit. The caller computes amountNpr with @bos/money-rules.
import { z } from 'zod';

import { CurrencySchema, RateString } from '../money.js';
import { PositiveDecimalString } from '../receivables.js';

export const POSTING_PARTY_KINDS = ['customer', 'vendor', 'employee'] as const;

export const PostingDimsSchema = z.strictObject({
  projectId: z.guid().optional(),
  costCenterId: z.guid().optional(),
  departmentId: z.guid().optional(),
  employeeId: z.guid().optional(),
  taxCodeId: z.guid().optional(),
  withholdingCodeId: z.guid().optional(),
  openItemId: z.guid().optional(),
  assetId: z.guid().optional(),
});
export type PostingDims = z.infer<typeof PostingDimsSchema>;

export const PostingLinkSchema = z.strictObject({
  ownerType: z.string().min(1).max(60),
  ownerId: z.guid(),
});
export type PostingLink = z.infer<typeof PostingLinkSchema>;

export const PostingComponentSchema = z.strictObject({
  key: z.string().min(1).max(60),
  /** Document currency, above zero, at most 2 decimals. */
  amount: PositiveDecimalString,
  /** NPR, above zero, at most 2 decimals. */
  amountNpr: PositiveDecimalString,
  link: PostingLinkSchema.optional(),
  dims: PostingDimsSchema.optional(),
  memo: z.string().max(500).optional(),
});
export type PostingComponent = z.infer<typeof PostingComponentSchema>;

export const PostingReversesSchema = z.strictObject({
  sourceType: z.string().min(1),
  sourceId: z.guid(),
  eventType: z.string().min(1),
});
export type PostingReverses = z.infer<typeof PostingReversesSchema>;

export const PostingEventV2Schema = z.strictObject({
  eventType: z.string().min(1).max(80),
  sourceType: z.string().min(1).max(60),
  sourceId: z.guid(),
  /** Kathmandu day; decides the period. */
  accountingDate: z.iso.date(),
  documentDate: z.iso.date(),
  documentNumber: z.string().max(80).optional(),
  currency: CurrencySchema,
  /** NPR per unit; '1' for NPR. */
  fxRate: RateString,
  /** Required unless NPR. */
  fxSource: z.string().nullable().optional(),
  /** Required unless NPR. */
  fxDate: z.iso.date().nullable().optional(),
  party: z.strictObject({ kind: z.enum(POSTING_PARTY_KINDS), id: z.guid() }).optional(),
  /** At least one, or none when `reverses` is set (checked by recordPosting, not here). */
  components: z.array(PostingComponentSchema),
  reverses: PostingReversesSchema.optional(),
});
export type PostingEventV2 = z.infer<typeof PostingEventV2Schema>;
