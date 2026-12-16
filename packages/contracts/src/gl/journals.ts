// Journal, ledger and trial balance contracts (P7 unit F09).
import { z } from 'zod';

import { GlAccountRefDtoSchema } from '../finance/common.js';
import { limitOffset } from '../list-query.js';
import { DecimalString, RateString } from '../money.js';
import { GlAccountTypeSchema, GlBooksStateSchema } from '../posting/books.js';
import { JournalTypeSchema } from './ledger.js';

const instant = z.iso.datetime({ offset: true });

export const JournalListQuerySchema = z.strictObject({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  accountId: z.guid().optional(),
  journalType: JournalTypeSchema.optional(),
  sourceType: z.string().max(40).optional(),
  number: z.string().max(40).optional(),
  periodId: z.guid().optional(),
  ...limitOffset({ max: 100, fallback: 25 }),
});
export type JournalListQuery = z.infer<typeof JournalListQuerySchema>;

export const JournalExportBodySchema = z.strictObject({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  accountId: z.guid().optional(),
  journalType: JournalTypeSchema.optional(),
  sourceType: z.string().max(40).optional(),
  number: z.string().max(40).optional(),
  periodId: z.guid().optional(),
});
export type JournalExportBody = z.infer<typeof JournalExportBodySchema>;

export const JournalDtoSchema = z.strictObject({
  id: z.guid(),
  postingEventId: z.guid(),
  revision: z.number().int(),
  number: z.string().nullable(),
  seq: z.number().int().nullable(),
  fiscalYear: z.string().nullable(),
  fiscalPeriodId: z.guid().nullable(),
  accountingDate: z.iso.date(),
  documentDate: z.iso.date(),
  journalType: JournalTypeSchema,
  reversesJournalId: z.guid().nullable(),
  ruleSetId: z.guid().nullable(),
  sourceType: z.string(),
  sourceId: z.guid(),
  sourceNumber: z.string().nullable(),
  memo: z.string().nullable(),
  totalNpr: DecimalString,
  postedBy: z.guid().nullable(),
  createdAt: instant,
  periodName: z.string().nullable(),
  superseded: z.boolean(),
});
export type JournalDto = z.infer<typeof JournalDtoSchema>;

export const JournalLineDtoSchema = z.strictObject({
  id: z.guid(),
  journalId: z.guid(),
  lineNo: z.number().int(),
  glAccountId: z.guid(),
  debitNpr: DecimalString,
  creditNpr: DecimalString,
  currency: z.string().length(3),
  amount: DecimalString,
  fxRate: RateString,
  componentKey: z.string().nullable(),
  accountingDate: z.iso.date(),
  customerPartyId: z.guid().nullable(),
  vendorPartyId: z.guid().nullable(),
  employeeId: z.guid().nullable(),
  projectId: z.guid().nullable(),
  costCenterId: z.guid().nullable(),
  departmentId: z.guid().nullable(),
  taxCodeId: z.guid().nullable(),
  withholdingCodeId: z.guid().nullable(),
  bankAccountId: z.guid().nullable(),
  cashAccountId: z.guid().nullable(),
  assetId: z.guid().nullable(),
  openItemId: z.guid().nullable(),
  memo: z.string().nullable(),
  account: GlAccountRefDtoSchema,
  partyName: z.string().nullable(),
  projectName: z.string().nullable(),
  costCenterName: z.string().nullable(),
});
export type JournalLineDto = z.infer<typeof JournalLineDtoSchema>;

export const JournalDetailDtoSchema = JournalDtoSchema.extend({
  lines: z.array(JournalLineDtoSchema),
  sourceHref: z.string().nullable(),
  reversedByJournalId: z.guid().nullable(),
});
export type JournalDetailDto = z.infer<typeof JournalDetailDtoSchema>;

export const AccountLedgerQuerySchema = z
  .strictObject({
    from: z.iso.date(),
    to: z.iso.date(),
    projectId: z.guid().optional(),
    costCenterId: z.guid().optional(),
    ...limitOffset({ max: 100, fallback: 100 }),
  })
  .refine((q) => q.from <= q.to, {
    path: ['to'],
    message: 'The end date is before the start date',
  });
export type AccountLedgerQuery = z.infer<typeof AccountLedgerQuerySchema>;

export const AccountLedgerExportBodySchema = z
  .strictObject({
    from: z.iso.date(),
    to: z.iso.date(),
    projectId: z.guid().optional(),
    costCenterId: z.guid().optional(),
  })
  .refine((q) => q.from <= q.to, {
    path: ['to'],
    message: 'The end date is before the start date',
  });
export type AccountLedgerExportBody = z.infer<typeof AccountLedgerExportBodySchema>;

export const AccountLedgerLineDtoSchema = z.strictObject({
  journalId: z.guid(),
  journalNumber: z.string().nullable(),
  accountingDate: z.iso.date(),
  sourceType: z.string(),
  sourceNumber: z.string().nullable(),
  memo: z.string().nullable(),
  debitNpr: DecimalString,
  creditNpr: DecimalString,
  balanceNpr: DecimalString,
  partyName: z.string().nullable(),
});
export type AccountLedgerLineDto = z.infer<typeof AccountLedgerLineDtoSchema>;

export const AccountLedgerDtoSchema = z.strictObject({
  account: GlAccountRefDtoSchema,
  openingNpr: DecimalString,
  closingNpr: DecimalString,
  lines: z.array(AccountLedgerLineDtoSchema),
});
export type AccountLedgerDto = z.infer<typeof AccountLedgerDtoSchema>;

export const TrialBalanceQuerySchema = z
  .strictObject({
    asOf: z.iso.date().optional(),
    periodId: z.guid().optional(),
  })
  .refine((q) => !(q.asOf && q.periodId), {
    path: ['periodId'],
    message: 'Give a date or a period, not both',
  });
export type TrialBalanceQuery = z.infer<typeof TrialBalanceQuerySchema>;

export const TrialBalanceExportBodySchema = TrialBalanceQuerySchema;
export type TrialBalanceExportBody = z.infer<typeof TrialBalanceExportBodySchema>;

export const TrialBalanceRowDtoSchema = z.strictObject({
  account: GlAccountRefDtoSchema,
  type: GlAccountTypeSchema,
  depth: z.number().int(),
  openingNpr: DecimalString,
  debitNpr: DecimalString,
  creditNpr: DecimalString,
  closingNpr: DecimalString,
});
export type TrialBalanceRowDto = z.infer<typeof TrialBalanceRowDtoSchema>;

export const TrialBalanceDtoSchema = z.strictObject({
  asOf: z.iso.date(),
  /** First day of movement columns; null when no fiscal year holds asOf. */
  from: z.iso.date().nullable(),
  state: GlBooksStateSchema,
  rows: z.array(TrialBalanceRowDtoSchema),
  totalDebitNpr: DecimalString,
  totalCreditNpr: DecimalString,
  unpostedEvents: z.number().int(),
  reviewed: z.boolean(),
});
export type TrialBalanceDto = z.infer<typeof TrialBalanceDtoSchema>;
