import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { CurrencySchema, DecimalString, RateString } from '../money.js';
import { PaymentMethodSchema, PositiveDecimalString } from '../receivables.js';
import {
  PartyRefDtoSchema,
  ReasonVersionBodySchema,
  SecondPersonBodySchema,
  VersionBodySchema,
} from './common.js';

const id = z.guid();
const date = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);
const ver = z.number().int().min(1);
const paged = limitOffset({ max: 100, fallback: 25 });

export const BANK_ENTRY_KINDS = [
  'transfer',
  'bank_charge',
  'interest',
  'cash_deposit',
  'cash_withdrawal',
] as const;
export const BankEntryKindSchema = z.enum(BANK_ENTRY_KINDS);
export type BankEntryKind = z.infer<typeof BankEntryKindSchema>;
export const BANK_ENTRY_STATUSES = ['recorded', 'confirmed', 'reversed'] as const;
export const BankEntryStatusSchema = z.enum(BANK_ENTRY_STATUSES);
export type BankEntryStatus = z.infer<typeof BankEntryStatusSchema>;
export const CHEQUE_DIRECTIONS = ['issued', 'received'] as const;
export const ChequeDirectionSchema = z.enum(CHEQUE_DIRECTIONS);
export type ChequeDirection = z.infer<typeof ChequeDirectionSchema>;
export const CHEQUE_STATUSES = ['open', 'cleared', 'bounced', 'cancelled', 'stale'] as const;
export const ChequeStatusSchema = z.enum(CHEQUE_STATUSES);
export type ChequeStatus = z.infer<typeof ChequeStatusSchema>;
export const BankAccountKindSchema = z.enum(['bank', 'cash']);
export type BankAccountKind = z.infer<typeof BankAccountKindSchema>;

export const CashAccountDtoSchema = z.object({
  id,
  name: z.string(),
  currency: CurrencySchema,
  custodianUserId: id.nullable(),
  status: z.enum(['active', 'retired']),
  retiredAt: instant.nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  custodianName: z.string().nullable(),
  balance: DecimalString,
});
export type CashAccountDto = z.infer<typeof CashAccountDtoSchema>;

export const CreateCashAccountBodySchema = z.strictObject({
  name: text(120),
  currency: CurrencySchema,
  custodianUserId: id.optional(),
});
export type CreateCashAccountBody = z.infer<typeof CreateCashAccountBodySchema>;

export const UpdateCashAccountBodySchema = z.strictObject({
  expectedVersion: ver,
  account: z.strictObject({
    name: text(120).optional(),
    custodianUserId: id.nullable().optional(),
  }),
});
export type UpdateCashAccountBody = z.infer<typeof UpdateCashAccountBodySchema>;

export const RetireCashAccountBodySchema = VersionBodySchema;
export type RetireCashAccountBody = z.infer<typeof RetireCashAccountBodySchema>;

export const BankAccountSummaryDtoSchema = z.object({
  kind: BankAccountKindSchema,
  id,
  name: z.string(),
  currency: CurrencySchema,
  bookBalance: DecimalString,
  bookBalanceNpr: DecimalString,
  lastReconciledOn: date.nullable(),
  isPayrollAccount: z.boolean(),
  linked: z.boolean(),
});
export type BankAccountSummaryDto = z.infer<typeof BankAccountSummaryDtoSchema>;

/** company_bank_accounts has no version column, so the mark is set idempotently without one (section 15). */
export const MarkPayrollAccountBodySchema = z.strictObject({ isPayrollAccount: z.boolean() });
export type MarkPayrollAccountBody = z.infer<typeof MarkPayrollAccountBodySchema>;

export const BankBookQuerySchema = z.strictObject({
  kind: BankAccountKindSchema,
  from: date,
  to: date,
  ...paged,
});
export type BankBookQuery = z.infer<typeof BankBookQuerySchema>;

export const BankBookLineDtoSchema = z.strictObject({
  journalLineId: id,
  journalId: id,
  date,
  sourceType: z.string(),
  sourceNumber: z.string().nullable(),
  memo: z.string().nullable(),
  moneyIn: DecimalString,
  moneyOut: DecimalString,
  balance: DecimalString,
  reconciled: z.boolean(),
});
export type BankBookLineDto = z.infer<typeof BankBookLineDtoSchema>;

export const BankBookDtoSchema = z.object({
  account: BankAccountSummaryDtoSchema,
  opening: DecimalString,
  closing: DecimalString,
  lines: z.array(BankBookLineDtoSchema),
});
export type BankBookDto = z.infer<typeof BankBookDtoSchema>;

export const BankEntryListQuerySchema = z.strictObject({
  status: BankEntryStatusSchema.optional(),
  kind: BankEntryKindSchema.optional(),
  accountId: id.optional(),
  from: date.optional(),
  to: date.optional(),
  ...paged,
});
export type BankEntryListQuery = z.infer<typeof BankEntryListQuerySchema>;

export const RecordBankEntryBodySchema = z.strictObject({
  kind: BankEntryKindSchema,
  fromBankAccountId: id.optional(),
  fromCashAccountId: id.optional(),
  toBankAccountId: id.optional(),
  toCashAccountId: id.optional(),
  amount: PositiveDecimalString,
  currency: CurrencySchema,
  entryDate: date,
  reference: text(80).optional(),
  memo: text(300).optional(),
  fxRate: RateString.optional(),
  fxSource: text(60).optional(),
  fxDate: date.optional(),
});
export type RecordBankEntryBody = z.infer<typeof RecordBankEntryBodySchema>;

export const ConfirmBankEntryBodySchema = SecondPersonBodySchema;
export type ConfirmBankEntryBody = z.infer<typeof ConfirmBankEntryBodySchema>;
export const ReverseBankEntryBodySchema = ReasonVersionBodySchema;
export type ReverseBankEntryBody = z.infer<typeof ReverseBankEntryBodySchema>;

export const BankEntryDtoSchema = z.object({
  id,
  number: z.string().nullable(),
  seq: z.number().int().nullable(),
  fiscalYear: z.string().nullable(),
  kind: BankEntryKindSchema,
  fromBankAccountId: id.nullable(),
  fromCashAccountId: id.nullable(),
  toBankAccountId: id.nullable(),
  toCashAccountId: id.nullable(),
  amount: DecimalString,
  currency: CurrencySchema,
  entryDate: date,
  reference: z.string().nullable(),
  memo: z.string().nullable(),
  status: BankEntryStatusSchema,
  recordedBy: id,
  confirmedBy: id.nullable(),
  confirmedAt: instant.nullable(),
  soleEligibleReason: z.string().nullable(),
  reversalReason: z.string().nullable(),
  fxRate: RateString.nullable(),
  fxSource: z.string().nullable(),
  fxDate: date.nullable(),
  amountNpr: DecimalString.nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  fromAccountName: z.string().nullable(),
  toAccountName: z.string().nullable(),
  recordedByName: z.string(),
});
export type BankEntryDto = z.infer<typeof BankEntryDtoSchema>;

export const ChequeListQuerySchema = z.strictObject({
  status: ChequeStatusSchema.optional(),
  direction: ChequeDirectionSchema.optional(),
  bankAccountId: id.optional(),
  ...paged,
});
export type ChequeListQuery = z.infer<typeof ChequeListQuerySchema>;

export const RegisterChequeBodySchema = z.strictObject({
  direction: ChequeDirectionSchema,
  bankAccountId: id,
  chequeNo: text(40),
  chequeDate: date,
  amount: PositiveDecimalString,
  currency: CurrencySchema,
  partyName: text(200),
  payoutId: id.optional(),
  paymentId: id.optional(),
});
export type RegisterChequeBody = z.infer<typeof RegisterChequeBodySchema>;

export const ClearChequeBodySchema = z.strictObject({ expectedVersion: ver, clearedOn: date });
export type ClearChequeBody = z.infer<typeof ClearChequeBodySchema>;
export const BounceChequeBodySchema = ReasonVersionBodySchema;
export type BounceChequeBody = z.infer<typeof BounceChequeBodySchema>;
export const CancelChequeBodySchema = z.strictObject({
  expectedVersion: ver,
  status: z.enum(['cancelled', 'stale']),
  reason: text(500),
});
export type CancelChequeBody = z.infer<typeof CancelChequeBodySchema>;

export const ChequeDtoSchema = z.object({
  id,
  direction: ChequeDirectionSchema,
  bankAccountId: id,
  chequeNo: z.string(),
  chequeDate: date,
  amount: DecimalString,
  currency: CurrencySchema,
  partyName: z.string(),
  payoutId: id.nullable(),
  paymentId: id.nullable(),
  status: ChequeStatusSchema,
  clearedOn: date.nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  bankAccountName: z.string(),
});
export type ChequeDto = z.infer<typeof ChequeDtoSchema>;

export const UnassignedDepositListQuerySchema = z.strictObject({ ...paged });
export type UnassignedDepositListQuery = z.infer<typeof UnassignedDepositListQuerySchema>;

export const UnassignedDepositDtoSchema = z.object({
  paymentId: id,
  number: z.string(),
  receivedOn: date,
  customer: PartyRefDtoSchema,
  method: PaymentMethodSchema,
  currency: CurrencySchema,
  amount: DecimalString,
  depositBankAccountId: id.nullable(),
  depositCashAccountId: id.nullable(),
  version: z.number().int(),
});
export type UnassignedDepositDto = z.infer<typeof UnassignedDepositDtoSchema>;

export const AssignDepositAccountBodySchema = z
  .strictObject({
    expectedVersion: ver,
    depositBankAccountId: id.optional(),
    depositCashAccountId: id.optional(),
  })
  .refine(
    (b) => (b.depositBankAccountId === undefined) !== (b.depositCashAccountId === undefined),
    {
      message: 'Choose exactly one account',
      path: ['depositBankAccountId'],
    },
  );
export type AssignDepositAccountBody = z.infer<typeof AssignDepositAccountBodySchema>;
