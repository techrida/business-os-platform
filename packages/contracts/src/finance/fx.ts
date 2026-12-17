// FX rate corrections and currency revaluation (P7 unit F22). Routes: names/finance/api.md section 4.20.
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { CurrencySchema, DecimalString, RateString } from '../money.js';

export const FX_RATE_CORRECTION_STATUSES = ['pending_approval', 'applied', 'rejected'] as const;
export const FxRateCorrectionStatusSchema = z.enum(FX_RATE_CORRECTION_STATUSES);
export type FxRateCorrectionStatus = z.infer<typeof FxRateCorrectionStatusSchema>;

export const FX_REVALUATION_RUN_STATUSES = [
  'draft',
  'pending_approval',
  'posted',
  'reversed',
] as const;
export const FxRevaluationRunStatusSchema = z.enum(FX_REVALUATION_RUN_STATUSES);
export type FxRevaluationRunStatus = z.infer<typeof FxRevaluationRunStatusSchema>;

export const FX_REVALUATION_SIDES = ['receivable', 'payable', 'bank'] as const;
export const FxRevaluationSideSchema = z.enum(FX_REVALUATION_SIDES);
export type FxRevaluationSide = z.infer<typeof FxRevaluationSideSchema>;

export const CorrectFxRateBodySchema = z.strictObject({
  newRateNpr: RateString,
  reason: z.string().trim().min(1).max(500),
});
export type CorrectFxRateBody = z.infer<typeof CorrectFxRateBodySchema>;

export const FxRateCorrectionListQuerySchema = z.object({
  status: FxRateCorrectionStatusSchema.optional(),
  ...limitOffset(),
});
export type FxRateCorrectionListQuery = z.infer<typeof FxRateCorrectionListQuerySchema>;

export const FxRateCorrectionDtoSchema = z.object({
  id: z.guid(),
  fxRateId: z.guid(),
  newRateNpr: RateString,
  reason: z.string(),
  status: FxRateCorrectionStatusSchema,
  approvalRequestId: z.guid().nullable(),
  requestedBy: z.guid(),
  appliedAt: z.iso.datetime().nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  currency: CurrencySchema,
  rateDate: z.iso.date(),
  oldRateNpr: RateString,
  requestedByName: z.string(),
});
export type FxRateCorrectionDto = z.infer<typeof FxRateCorrectionDtoSchema>;

export const FxRevaluationRateSchema = z.object({
  currency: CurrencySchema,
  rateNpr: RateString,
  fxRateId: z.guid(),
});
export type FxRevaluationRate = z.infer<typeof FxRevaluationRateSchema>;

export const CreateFxRevaluationBodySchema = z.strictObject({
  fiscalPeriodId: z.guid(),
});
export type CreateFxRevaluationBody = z.infer<typeof CreateFxRevaluationBodySchema>;

export const FxRevaluationListQuerySchema = z.object({ ...limitOffset() });
export type FxRevaluationListQuery = z.infer<typeof FxRevaluationListQuerySchema>;

export const FxRevaluationRunDtoSchema = z.object({
  id: z.guid(),
  fiscalPeriodId: z.guid(),
  asOfDate: z.iso.date(),
  rates: z.array(FxRevaluationRateSchema),
  status: FxRevaluationRunStatusSchema,
  approvalRequestId: z.guid().nullable(),
  preparedBy: z.guid(),
  postedAt: z.iso.datetime().nullable(),
  reversedAt: z.iso.datetime().nullable(),
  totalGainNpr: DecimalString,
  totalLossNpr: DecimalString,
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  periodName: z.string(),
});
export type FxRevaluationRunDto = z.infer<typeof FxRevaluationRunDtoSchema>;

export const FxRevaluationLineDtoSchema = z.object({
  id: z.guid(),
  runId: z.guid(),
  openItemId: z.guid().nullable(),
  bankAccountId: z.guid().nullable(),
  currency: CurrencySchema,
  openAmount: DecimalString,
  carryingNpr: DecimalString,
  revaluedNpr: DecimalString,
  differenceNpr: DecimalString,
  createdAt: z.iso.datetime(),
  label: z.string(),
  side: FxRevaluationSideSchema,
});
export type FxRevaluationLineDto = z.infer<typeof FxRevaluationLineDtoSchema>;

export const FxRevaluationRunDetailDtoSchema = FxRevaluationRunDtoSchema.extend({
  lines: z.array(FxRevaluationLineDtoSchema),
});
export type FxRevaluationRunDetailDto = z.infer<typeof FxRevaluationRunDetailDtoSchema>;
