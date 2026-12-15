// Payment batches and bank file contracts (P7 unit F14; names/finance/api.md 4.13, 5.10).
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { CurrencySchema, DecimalString } from '../money.js';
import { VersionBodySchema } from './common.js';
import { PayoutDtoSchema } from './payouts.js';

const id = z.guid();
const instant = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);

/** The first line of the bank file and the label on the batch pages while the bank has not accepted the format. */
export const BANK_FILE_FORMAT_LABEL = 'Format not confirmed by the bank';

export const PAYOUT_BATCH_STATUSES = ['draft', 'exported', 'confirmed', 'cancelled'] as const;
export const PayoutBatchStatusSchema = z.enum(PAYOUT_BATCH_STATUSES);
export type PayoutBatchStatus = z.infer<typeof PayoutBatchStatusSchema>;

export const PayoutBatchListQuerySchema = z.strictObject({
  status: PayoutBatchStatusSchema.optional(),
  fromBankAccountId: id.optional(),
  ...limitOffset({ max: 100, fallback: 25 }),
});
export type PayoutBatchListQuery = z.infer<typeof PayoutBatchListQuerySchema>;

export const CreatePayoutBatchBodySchema = z.strictObject({
  fromBankAccountId: id,
  payoutIds: z.array(id).min(1).max(500),
});
export type CreatePayoutBatchBody = z.infer<typeof CreatePayoutBatchBodySchema>;

export const ExportPayoutBatchBodySchema = VersionBodySchema;
export type ExportPayoutBatchBody = z.infer<typeof ExportPayoutBatchBodySchema>;
export const CancelPayoutBatchBodySchema = VersionBodySchema;
export type CancelPayoutBatchBody = z.infer<typeof CancelPayoutBatchBodySchema>;

export const PayoutBatchResultSchema = z
  .strictObject({
    payoutId: id,
    outcome: z.enum(['paid', 'failed']),
    bankReference: text(80).optional(),
    failureReason: text(300).optional(),
  })
  .refine((r) => r.outcome !== 'failed' || r.failureReason !== undefined, {
    message: 'Say why the bank did not pay this payment',
    path: ['failureReason'],
  });
export type PayoutBatchResult = z.infer<typeof PayoutBatchResultSchema>;

export const ConfirmPayoutBatchBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  soleEligibleReason: text(500).optional(),
  results: z.array(PayoutBatchResultSchema).min(1),
});
export type ConfirmPayoutBatchBody = z.infer<typeof ConfirmPayoutBatchBodySchema>;

export const PayoutBatchDtoSchema = z.object({
  id,
  number: z.string(),
  seq: z.number().int(),
  fiscalYear: z.string(),
  fromBankAccountId: id,
  currency: CurrencySchema,
  status: PayoutBatchStatusSchema,
  containsSalary: z.boolean(),
  exportDocumentId: id.nullable(),
  exportedAt: instant.nullable(),
  exportedBy: id.nullable(),
  exportCount: z.number().int(),
  totalAmount: DecimalString,
  confirmedBy: id.nullable(),
  confirmedAt: instant.nullable(),
  createdBy: id,
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  fromAccountName: z.string(),
  payoutCount: z.number().int(),
  formatConfirmed: z.boolean(),
});
export type PayoutBatchDto = z.infer<typeof PayoutBatchDtoSchema>;

export const PayoutBatchDetailDtoSchema = PayoutBatchDtoSchema.extend({
  payouts: z.array(PayoutDtoSchema),
  payoutIdsWithoutProof: z.array(id),
});
export type PayoutBatchDetailDto = z.infer<typeof PayoutBatchDetailDtoSchema>;
