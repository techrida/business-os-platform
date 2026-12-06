// Withholding (TDS) codes as Settings edits them, and the two TDS registers (P7 unit F20). The return and payment
// schemas of the same file are P7 unit F21's.
import { z } from 'zod';

import { DecimalString } from '../money.js';
import { MasterDataNameSchema, TaxCodeCodeSchema } from '../master-data.js';
import { PartyRefDtoSchema } from './common.js';

export const WITHHOLDING_APPLIES_TO = ['receivable', 'payable', 'both'] as const;
export const WithholdingAppliesToSchema = z.enum(WITHHOLDING_APPLIES_TO);
export type WithholdingAppliesTo = z.infer<typeof WithholdingAppliesToSchema>;

const RateBp = z.number().int().min(0).max(10000);

/** One period of a withholding code, every column (names/finance/api.md rule A8), plus inUse. */
export const WithholdingCodeDtoSchema = z.strictObject({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  appliesTo: WithholdingAppliesToSchema,
  rateBp: RateBp,
  effectiveFrom: z.iso.date(),
  /** Exclusive: the first day the period no longer applies. */
  effectiveTo: z.iso.date().nullable(),
  version: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  isExample: z.boolean(),
  signoffId: z.guid().nullable(),
  /** A bill, bill line or receipt names this row: its rate, applies-to and start date are fixed. */
  inUse: z.boolean(),
});
export type WithholdingCodeDto = z.infer<typeof WithholdingCodeDtoSchema>;

export const CreateWithholdingCodeBodySchema = z
  .strictObject({
    code: TaxCodeCodeSchema,
    name: MasterDataNameSchema,
    appliesTo: WithholdingAppliesToSchema,
    rateBp: RateBp,
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date().optional(),
  })
  .refine((b) => b.effectiveTo === undefined || b.effectiveTo > b.effectiveFrom, {
    message: 'The end date must be after the start date',
    path: ['effectiveTo'],
  });
export type CreateWithholdingCodeBody = z.infer<typeof CreateWithholdingCodeBodySchema>;

export const UpdateWithholdingCodeBodySchema = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    name: MasterDataNameSchema.optional(),
    appliesTo: WithholdingAppliesToSchema.optional(),
    rateBp: RateBp.optional(),
    effectiveFrom: z.iso.date().optional(),
  })
  .refine(
    (b) =>
      b.name !== undefined ||
      b.appliesTo !== undefined ||
      b.rateBp !== undefined ||
      b.effectiveFrom !== undefined,
    { message: 'Change at least one field', path: ['name'] },
  );
export type UpdateWithholdingCodeBody = z.infer<typeof UpdateWithholdingCodeBodySchema>;

export const TDS_REGISTERS = ['deducted', 'withheld'] as const;
export const TdsRegisterSchema = z.enum(TDS_REGISTERS);
export type TdsRegister = z.infer<typeof TdsRegisterSchema>;

export const TdsRegisterQuerySchema = z
  .strictObject({
    from: z.iso.date(),
    to: z.iso.date(),
    withholdingCodeId: z.guid().optional(),
    partyId: z.guid().optional(),
    export: z.literal('1').optional(),
  })
  .refine((q) => q.from <= q.to, { message: 'from must not be after to', path: ['to'] });
export type TdsRegisterQuery = z.infer<typeof TdsRegisterQuerySchema>;

export const TdsRegisterRowSchema = z.strictObject({
  date: z.iso.date(),
  party: PartyRefDtoSchema,
  pan: z.string().nullable(),
  documentNumber: z.string(),
  /** The code, or '' when a receipt names none. */
  withholdingCode: z.string(),
  /** Percent text ("1.5"), or '' when a receipt names no code. */
  ratePercent: z.string(),
  baseNpr: DecimalString,
  tdsNpr: DecimalString,
  /** Paid to the tax office. '0.00' until P7 unit F21 records tax payments. */
  paidNpr: DecimalString,
  sourceType: z.string(),
  sourceId: z.guid(),
});
export type TdsRegisterRow = z.infer<typeof TdsRegisterRowSchema>;

export const TdsRegisterDtoSchema = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
  rows: z.array(TdsRegisterRowSchema),
  totalBaseNpr: DecimalString,
  totalTdsNpr: DecimalString,
  /** False while any withholding code of the tenant is still an example. */
  reviewed: z.boolean(),
});
export type TdsRegisterDto = z.infer<typeof TdsRegisterDtoSchema>;
