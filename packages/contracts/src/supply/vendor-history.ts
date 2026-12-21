import { z } from 'zod';

import { DecimalString } from '../money.js';

export const VENDOR_HISTORY_KINDS = [
  'rfq',
  'quotation',
  'purchase_order',
  'receipt',
  'bill',
] as const;
export const VENDOR_HISTORY_PAGE_SIZE = 50;

export const ListVendorHistoryQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
export type ListVendorHistoryQuery = z.infer<typeof ListVendorHistoryQuerySchema>;

export const VendorHistoryRowSchema = z.strictObject({
  kind: z.enum(VENDOR_HISTORY_KINDS),
  id: z.guid(),
  number: z.string().nullable(),
  status: z.string(),
  date: z.iso.date(),
  amountNpr: DecimalString.nullable(),
});
export type VendorHistoryRow = z.infer<typeof VendorHistoryRowSchema>;

/** One recorded action on a record: never the stored before and after values. */
export const RecordActivityRowSchema = z.strictObject({
  id: z.string().regex(/^\d+$/),
  occurredAt: z.iso.datetime({ offset: true }),
  actorName: z.string().nullable(),
  label: z.string(),
  detail: z.string().nullable(),
});
export type RecordActivityRow = z.infer<typeof RecordActivityRowSchema>;
export const RECORD_ACTIVITY_LIMIT = 50;

export const VENDOR_HISTORY_KIND_LABELS: Readonly<
  Record<(typeof VENDOR_HISTORY_KINDS)[number], string>
> = {
  rfq: 'RFQ',
  quotation: 'Quotation',
  purchase_order: 'Purchase order',
  receipt: 'Goods receipt',
  bill: 'Bill',
};
