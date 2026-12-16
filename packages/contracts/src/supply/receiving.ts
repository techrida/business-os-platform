// Goods receipt stock fields (P7 unit S26; names/supply/api.md 3.20).
import { z } from 'zod';

import { QuantityString } from '../quotations.js';

const text = (max: number) => z.string().trim().min(1).max(max);

/** One batch a batch-tracked receipt line took in. The batches of a line add up to its quantity. */
export const ReceiptLineBatchBodySchema = z.strictObject({
  batchNo: text(100),
  quantity: QuantityString,
  expiryOn: z.iso.date().optional(),
});
export type ReceiptLineBatchBody = z.infer<typeof ReceiptLineBatchBodySchema>;
