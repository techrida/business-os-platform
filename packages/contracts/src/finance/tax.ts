// Withholding (TDS) codes as Settings edits them, and the two TDS registers (P7 unit F20). The return and payment
// schemas of the same file are P7 unit F21's.
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { DecimalString } from '../money.js';
import { MasterDataNameSchema, TaxCodeCodeSchema } from '../master-data.js';
import { PaymentMethodSchema, PositiveDecimalString } from '../receivables.js';
import { PartyRefDtoSchema, ReasonVersionBodySchema } from './common.js';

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

// VAT returns and tax payments (P7 unit F21). Routes: names/finance/api.md 4.19.
const taxId = z.guid();
const taxDate = z.iso.date();
const taxText = (max: number) => z.string().trim().min(1).max(max);

export const TAX_RETURN_KINDS = ['vat'] as const;
export const TaxReturnKindSchema = z.enum(TAX_RETURN_KINDS);
export type TaxReturnKind = z.infer<typeof TaxReturnKindSchema>;
export const TAX_RETURN_STATUSES = ['draft', 'prepared', 'filed', 'amended'] as const;
export const TaxReturnStatusSchema = z.enum(TAX_RETURN_STATUSES);
export type TaxReturnStatus = z.infer<typeof TaxReturnStatusSchema>;
export const TAX_PAYMENT_KINDS = ['vat', 'tds'] as const;
export const TaxPaymentKindSchema = z.enum(TAX_PAYMENT_KINDS);
export type TaxPaymentKind = z.infer<typeof TaxPaymentKindSchema>;

/** One VAT month in NPR. Sales and purchase values are signed (credit notes count negative). */
export const VatReturnFiguresSchema = z.strictObject({
  salesTaxableNpr: DecimalString,
  salesExemptNpr: DecimalString,
  salesExportNpr: DecimalString,
  outputVatNpr: DecimalString,
  purchasesTaxableNpr: DecimalString,
  purchasesExemptNpr: DecimalString,
  importsTaxableNpr: DecimalString,
  inputVatNpr: DecimalString,
  creditNotesVatNpr: DecimalString,
  debitNotesVatNpr: DecimalString,
  broughtForwardNpr: DecimalString,
  netPayableNpr: DecimalString,
  carryForwardNpr: DecimalString,
});
export type VatReturnFigures = z.infer<typeof VatReturnFiguresSchema>;

export const TaxReturnListQuerySchema = z.strictObject({
  kind: TaxReturnKindSchema.optional(),
  fiscalYearId: taxId.optional(),
  fiscalPeriodId: taxId.optional(),
  status: TaxReturnStatusSchema.optional(),
  ...limitOffset(),
});
export type TaxReturnListQuery = z.infer<typeof TaxReturnListQuerySchema>;

export const TaxReturnExportQuerySchema = z.strictObject({ export: z.literal('1').optional() });
export type TaxReturnExportQuery = z.infer<typeof TaxReturnExportQuerySchema>;

export const OpenTaxReturnBodySchema = z.strictObject({
  kind: TaxReturnKindSchema,
  fiscalPeriodId: taxId,
});
export type OpenTaxReturnBody = z.infer<typeof OpenTaxReturnBodySchema>;

export const FileTaxReturnBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  filedOn: taxDate,
  filingReference: taxText(80),
  proofDocumentId: taxId,
});
export type FileTaxReturnBody = z.infer<typeof FileTaxReturnBodySchema>;

export const AmendTaxReturnBodySchema = ReasonVersionBodySchema;
export type AmendTaxReturnBody = z.infer<typeof AmendTaxReturnBodySchema>;

/** The ledger's VAT for the same month, beside the return's figures. Null while the books are not set up. */
export const TaxReturnTieOutSchema = z.strictObject({
  ledgerOutputVatNpr: DecimalString,
  ledgerInputVatNpr: DecimalString,
});
export type TaxReturnTieOut = z.infer<typeof TaxReturnTieOutSchema>;

/** Every column of tax_returns (names/finance/api.md rule A8), plus the read fields. */
export const TaxReturnDtoSchema = z.strictObject({
  id: taxId,
  kind: TaxReturnKindSchema,
  fiscalPeriodId: taxId,
  revision: z.number().int().min(1),
  status: TaxReturnStatusSchema,
  figures: VatReturnFiguresSchema,
  preparedBy: taxId.nullable(),
  preparedAt: z.iso.datetime().nullable(),
  filedOn: taxDate.nullable(),
  filedBy: taxId.nullable(),
  filingReference: z.string().nullable(),
  proofDocumentId: taxId.nullable(),
  version: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  periodName: z.string(),
  isExample: z.boolean(),
  paidNpr: DecimalString,
  filingEnabled: z.boolean(),
  tieOut: TaxReturnTieOutSchema.nullable(),
});
export type TaxReturnDto = z.infer<typeof TaxReturnDtoSchema>;

export const TaxPaymentLineInputSchema = z.strictObject({
  kind: TaxPaymentKindSchema,
  fiscalPeriodId: taxId,
  amount: PositiveDecimalString,
  voucherReference: taxText(80).optional(),
});
export type TaxPaymentLineInput = z.infer<typeof TaxPaymentLineInputSchema>;

export const RecordTaxPaymentBodySchema = z
  .strictObject({
    lines: z.array(TaxPaymentLineInputSchema).min(1),
    method: PaymentMethodSchema,
    fromBankAccountId: taxId.optional(),
    fromCashAccountId: taxId.optional(),
    paidOn: taxDate,
    bankReference: taxText(80).optional(),
    proofDocumentIds: z.array(taxId).max(5).optional(),
  })
  .refine((b) => (b.fromBankAccountId === undefined) !== (b.fromCashAccountId === undefined), {
    path: ['fromBankAccountId'],
    message: 'Choose one paying account',
  })
  .refine(
    (b) => new Set(b.lines.map((l) => `${l.kind}:${l.fiscalPeriodId}`)).size === b.lines.length,
    {
      path: ['lines'],
      message: 'Each tax and month can be paid once in a payment',
    },
  );
export type RecordTaxPaymentBody = z.infer<typeof RecordTaxPaymentBodySchema>;

/** Step 1 of a proof upload: a filing proof (owner: the return) or a payment proof (owner: the legal entity). */
export const TaxProofFileBodySchema = z
  .strictObject({
    ownerType: z.enum(['tax_return', 'tax_payment']),
    taxReturnId: taxId.optional(),
    filename: z.string().min(1).max(255),
    declaredMime: z.string().min(1).max(127),
    sizeBytes: z.number().int().positive(),
  })
  .refine((b) => (b.ownerType === 'tax_return') === (b.taxReturnId !== undefined), {
    path: ['taxReturnId'],
    message: 'A filing proof names its return; a payment proof names none',
  });
export type TaxProofFileBody = z.infer<typeof TaxProofFileBodySchema>;
