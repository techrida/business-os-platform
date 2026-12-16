// Payouts: payments the company made (P7 unit F11; names/finance/api.md). Bodies are strict objects; DTOs are not.
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { CurrencySchema, DecimalString, RateString } from '../money.js';
import { PaymentMethodSchema, PositiveDecimalString } from '../receivables.js';
import { ReasonVersionBodySchema, SecondPersonBodySchema, VersionBodySchema } from './common.js';

const id = z.guid();
const date = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);

export const PAYOUT_STATUSES = [
  'recorded',
  'confirmed',
  'rejected',
  'withdrawn',
  'reversed',
] as const;
export const PayoutStatusSchema = z.enum(PAYOUT_STATUSES);
export type PayoutStatus = z.infer<typeof PayoutStatusSchema>;

export const PAYOUT_PAYEE_KINDS = ['vendor', 'employee', 'tax_authority'] as const;
export const PayoutPayeeKindSchema = z.enum(PAYOUT_PAYEE_KINDS);
export type PayoutPayeeKind = z.infer<typeof PayoutPayeeKindSchema>;

export const PAYOUT_LINE_SOURCE_KINDS = [
  'payment_request_line',
  'open_item',
  'advance',
  'people_handoff',
  'tax_liability',
  'payslip',
] as const;
export const PayoutLineSourceKindSchema = z.enum(PAYOUT_LINE_SOURCE_KINDS);
export type PayoutLineSourceKind = z.infer<typeof PayoutLineSourceKindSchema>;

export const PAYOUT_DIRECTIONS = ['pay', 'collect'] as const;
export const PayoutDirectionSchema = z.enum(PAYOUT_DIRECTIONS);
export type PayoutDirection = z.infer<typeof PayoutDirectionSchema>;

export const PayoutListQuerySchema = z.strictObject({
  status: multi(PayoutStatusSchema),
  payeeKind: PayoutPayeeKindSchema.optional(),
  vendorId: id.optional(),
  paymentRequestId: id.optional(),
  batchId: id.optional(),
  from: date.optional(),
  to: date.optional(),
  q: searchParam,
  ...limitOffset({ max: 100, fallback: 25 }),
});
export type PayoutListQuery = z.infer<typeof PayoutListQuerySchema>;

export const PayoutLineInputSchema = z.strictObject({
  sourceKind: PayoutLineSourceKindSchema,
  paymentRequestLineId: id.optional(),
  openItemId: id.optional(),
  amount: PositiveDecimalString,
});
export type PayoutLineInput = z.infer<typeof PayoutLineInputSchema>;

export const RecordPayoutBodySchema = z.strictObject({
  paymentRequestId: id,
  method: PaymentMethodSchema,
  fromBankAccountId: id.optional(),
  fromCashAccountId: id.optional(),
  paidOn: date,
  bankReference: text(80).optional(),
  chequeNo: text(40).optional(),
  chequeDate: date.optional(),
  lines: z.array(PayoutLineInputSchema).min(1),
  proofDocumentIds: z.array(id).max(5).optional(),
  fxRate: RateString.optional(),
  fxSource: text(60).optional(),
  fxDate: date.optional(),
});
export type RecordPayoutBody = z.infer<typeof RecordPayoutBodySchema>;

export const UpdatePayoutBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  payout: RecordPayoutBodySchema,
});
export type UpdatePayoutBody = z.infer<typeof UpdatePayoutBodySchema>;

export const ConfirmPayoutBodySchema = SecondPersonBodySchema;
export type ConfirmPayoutBody = z.infer<typeof ConfirmPayoutBodySchema>;
export const RejectPayoutBodySchema = ReasonVersionBodySchema;
export type RejectPayoutBody = z.infer<typeof RejectPayoutBodySchema>;
export const ReversePayoutBodySchema = ReasonVersionBodySchema;
export type ReversePayoutBody = z.infer<typeof ReversePayoutBodySchema>;
export const WithdrawPayoutBodySchema = VersionBodySchema;
export type WithdrawPayoutBody = z.infer<typeof WithdrawPayoutBodySchema>;

export const AddPayoutProofBodySchema = z.strictObject({ documentId: id });
export type AddPayoutProofBody = z.infer<typeof AddPayoutProofBodySchema>;

/** Step 1 of a proof upload, before the payout exists: the file is filed under the payment request. */
export const PayoutProofFileBodySchema = z.strictObject({
  paymentRequestId: id,
  filename: z.string().min(1).max(255),
  declaredMime: z.string().min(1).max(127),
  sizeBytes: z.number().int().positive(),
});
export type PayoutProofFileBody = z.infer<typeof PayoutProofFileBodySchema>;

export const PayoutLineDtoSchema = z.object({
  id,
  payoutId: id,
  lineNo: z.number().int(),
  sourceKind: PayoutLineSourceKindSchema,
  paymentRequestLineId: id.nullable(),
  openItemId: id.nullable(),
  handoffId: id.nullable(),
  taxPaymentId: id.nullable(),
  payslipId: id.nullable(),
  amount: DecimalString,
  createdAt: instant,
  label: z.string(),
});
export type PayoutLineDto = z.infer<typeof PayoutLineDtoSchema>;

export const PayoutDtoSchema = z.object({
  id,
  number: z.string().nullable(),
  seq: z.number().int().nullable(),
  fiscalYear: z.string().nullable(),
  payeeKind: PayoutPayeeKindSchema,
  vendorId: id.nullable(),
  employeeId: id.nullable(),
  payrollRunId: id.nullable(),
  direction: PayoutDirectionSchema,
  paymentRequestId: id.nullable(),
  method: PaymentMethodSchema,
  fromBankAccountId: id.nullable(),
  fromCashAccountId: id.nullable(),
  payeeBankLast4: z.string().nullable(),
  currency: CurrencySchema,
  amount: DecimalString,
  paidOn: date,
  bankReference: z.string().nullable(),
  chequeId: id.nullable(),
  status: PayoutStatusSchema,
  recordedBy: id,
  confirmedBy: id.nullable(),
  confirmedAt: instant.nullable(),
  soleEligibleReason: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  reversalReason: z.string().nullable(),
  reversedBy: id.nullable(),
  reversedAt: instant.nullable(),
  fxRate: RateString.nullable(),
  fxSource: z.string().nullable(),
  fxDate: date.nullable(),
  amountNpr: DecimalString.nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  payeeName: z.string().nullable(),
  fromAccountName: z.string(),
  recordedByName: z.string(),
  confirmedByName: z.string().nullable(),
  paymentRequestNumber: z.string().nullable(),
  batchId: id.nullable(),
  batchNumber: z.string().nullable(),
});
export type PayoutDto = z.infer<typeof PayoutDtoSchema>;

export const PayoutDetailDtoSchema = PayoutDtoSchema.extend({
  lines: z.array(PayoutLineDtoSchema),
  proofDocumentIds: z.array(id),
  requestOutstanding: DecimalString.nullable(),
});
export type PayoutDetailDto = z.infer<typeof PayoutDetailDtoSchema>;

export const VendorAdvanceDtoSchema = z.object({
  openItemId: id,
  payoutId: id,
  payoutNumber: z.string(),
  paidOn: date,
  currency: CurrencySchema,
  amount: DecimalString,
  outstanding: DecimalString,
  purchaseOrderId: id.nullable(),
  purchaseOrderNumber: z.string().nullable(),
});
export type VendorAdvanceDto = z.infer<typeof VendorAdvanceDtoSchema>;

export const VendorAdvanceListQuerySchema = z.strictObject({
  vendorId: id.optional(),
  openOnly: z.enum(['true', 'false']).optional(),
  ...limitOffset({ max: 100, fallback: 25 }),
});
export type VendorAdvanceListQuery = z.infer<typeof VendorAdvanceListQuerySchema>;

export const ApplyVendorAdvanceBodySchema = z.strictObject({
  billOpenItemId: id,
  amount: PositiveDecimalString,
});
export type ApplyVendorAdvanceBody = z.infer<typeof ApplyVendorAdvanceBodySchema>;

/** A purchase order an advance can be requested against, with what is left to advance (server-computed). */
export const AdvanceOrderOptionDtoSchema = z.object({
  id,
  number: z.string(),
  vendorId: id,
  vendorName: z.string(),
  currency: CurrencySchema,
  approvedTotal: DecimalString,
  advancePercent: z.string(),
  advanceLimit: DecimalString,
  advanceLeft: DecimalString,
});
export type AdvanceOrderOptionDto = z.infer<typeof AdvanceOrderOptionDtoSchema>;
