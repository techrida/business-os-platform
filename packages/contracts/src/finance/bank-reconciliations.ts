// Bank reconciliation contracts (P7 unit F19). Money is a decimal string with 2 places.
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { DecimalString } from '../money.js';
import { BankStatementLineDtoSchema } from './bank-statements.js';
import { ReasonVersionBodySchema } from './common.js';

const id = z.guid();
const date = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const ver = z.number().int().min(1);
const text = (max: number) => z.string().trim().min(1).max(max);

export const BANK_RECONCILIATION_STATUSES = [
  'in_progress',
  'pending_approval',
  'approved',
] as const;
export const BankReconciliationStatusSchema = z.enum(BANK_RECONCILIATION_STATUSES);
export type BankReconciliationStatus = z.infer<typeof BankReconciliationStatusSchema>;

export const BankReconciliationListQuerySchema = z.strictObject({
  bankAccountId: id.optional(),
  status: BankReconciliationStatusSchema.optional(),
  ...limitOffset({ max: 100, fallback: 25 }),
});
export type BankReconciliationListQuery = z.infer<typeof BankReconciliationListQuerySchema>;

export const StartBankReconciliationBodySchema = z.strictObject({
  bankAccountId: id,
  asOfDate: date,
  statementBalance: DecimalString,
});
export type StartBankReconciliationBody = z.infer<typeof StartBankReconciliationBodySchema>;

export const MatchBodySchema = z.strictObject({
  expectedVersion: ver,
  statementLineIds: z.array(id).min(1),
  journalLineIds: z.array(id).min(1),
});
export type MatchBody = z.infer<typeof MatchBodySchema>;

export const UnmatchBodySchema = z.strictObject({ expectedVersion: ver, groupId: id });
export type UnmatchBody = z.infer<typeof UnmatchBodySchema>;

export const ExcludeStatementLineBodySchema = z.strictObject({
  expectedVersion: ver,
  statementLineId: id,
  reason: text(300),
});
export type ExcludeStatementLineBody = z.infer<typeof ExcludeStatementLineBodySchema>;

export const ReopenReconciliationBodySchema = ReasonVersionBodySchema;
export type ReopenReconciliationBody = z.infer<typeof ReopenReconciliationBodySchema>;

export const BankReconciliationDtoSchema = z.strictObject({
  id,
  bankAccountId: id,
  asOfDate: date,
  statementBalance: DecimalString,
  bookBalance: DecimalString,
  status: BankReconciliationStatusSchema,
  preparedBy: id,
  approvalRequestId: id.nullable(),
  approvedAt: instant.nullable(),
  reopenReason: z.string().nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  bankAccountName: z.string(),
  difference: DecimalString,
  preparedByName: z.string(),
});
export type BankReconciliationDto = z.infer<typeof BankReconciliationDtoSchema>;

export const BankReconciliationBookLineDtoSchema = z.strictObject({
  journalLineId: id,
  date,
  sourceType: z.string(),
  sourceNumber: z.string().nullable(),
  memo: z.string().nullable(),
  moneyIn: DecimalString,
  moneyOut: DecimalString,
  matched: z.boolean(),
});
export type BankReconciliationBookLineDto = z.infer<typeof BankReconciliationBookLineDtoSchema>;

export const BankMatchGroupDtoSchema = z.strictObject({
  id,
  statementLineIds: z.array(id),
  journalLineIds: z.array(id),
});
export type BankMatchGroupDto = z.infer<typeof BankMatchGroupDtoSchema>;

export const MATCH_SUGGESTION_REASONS = ['reference', 'amount_date'] as const;
export const BankMatchSuggestionDtoSchema = z.strictObject({
  statementLineId: id,
  journalLineIds: z.array(id),
  reason: z.enum(MATCH_SUGGESTION_REASONS),
});
export type BankMatchSuggestionDto = z.infer<typeof BankMatchSuggestionDtoSchema>;

export const BankReconciliationDetailDtoSchema = BankReconciliationDtoSchema.extend({
  statementLines: z.array(BankStatementLineDtoSchema),
  bookLines: z.array(BankReconciliationBookLineDtoSchema),
  groups: z.array(BankMatchGroupDtoSchema),
  suggestions: z.array(BankMatchSuggestionDtoSchema),
});
export type BankReconciliationDetailDto = z.infer<typeof BankReconciliationDetailDtoSchema>;
