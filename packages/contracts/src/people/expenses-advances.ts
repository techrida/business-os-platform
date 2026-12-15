// Travel advance contracts (P7 unit H16; plan names/people/api.md section 2c).
import { z } from 'zod';

import { DecimalString, CurrencySchema } from '../money.js';
import { limitOffset, multi } from '../list-query.js';
import {
  EmployeeRefDtoSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
  PeopleExpectedVersionSchema,
  PeopleReasonSchema,
} from './common.js';
import { ExpenseClaimStatusSchema } from './expenses.js';
import { ExpenseHandoffKindSchema } from './expenses-handoffs.js';

export const TRAVEL_ADVANCE_STATUSES = [
  'draft',
  'submitted',
  'returned',
  'rejected',
  'cancelled',
  'approved',
  'disbursed',
  'settled',
] as const;
export const TravelAdvanceStatusSchema = z.enum(TRAVEL_ADVANCE_STATUSES);
export type TravelAdvanceStatus = z.infer<typeof TravelAdvanceStatusSchema>;

export const ADVANCE_LEDGER_ENTRY_KINDS = [
  'disbursed',
  'claim_applied',
  'refund_received',
  'payroll_recovered',
  'written_off',
] as const;
export const AdvanceLedgerEntryKindSchema = z.enum(ADVANCE_LEDGER_ENTRY_KINDS);
export type AdvanceLedgerEntryKind = z.infer<typeof AdvanceLedgerEntryKindSchema>;

export const ADVANCE_LEDGER_SOURCE_TYPES = [
  'expense_payment_handoff',
  'expense_claim',
  'payroll_input_line',
  'manual',
] as const;
export const AdvanceLedgerSourceTypeSchema = z.enum(ADVANCE_LEDGER_SOURCE_TYPES);
export type AdvanceLedgerSourceType = z.infer<typeof AdvanceLedgerSourceTypeSchema>;

export const TravelAdvanceInputSchema = z.strictObject({
  employeeId: peopleId.optional(),
  purpose: z.string().trim().min(1).max(500),
  destination: z.string().trim().min(1).max(200),
  tripStart: peopleDate,
  tripEnd: peopleDate,
  currency: CurrencySchema,
  amount: DecimalString,
  costCenterId: peopleId,
  projectId: peopleId.nullable().optional(),
});
export type TravelAdvanceInput = z.infer<typeof TravelAdvanceInputSchema>;

export const CreateTravelAdvanceBodySchema = TravelAdvanceInputSchema;
export type CreateTravelAdvanceBody = z.infer<typeof CreateTravelAdvanceBodySchema>;

export const UpdateTravelAdvanceBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  advance: TravelAdvanceInputSchema,
});
export type UpdateTravelAdvanceBody = z.infer<typeof UpdateTravelAdvanceBodySchema>;

export const AdvanceReasonBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  reason: PeopleReasonSchema,
});
export type AdvanceReasonBody = z.infer<typeof AdvanceReasonBodySchema>;

export const AdvanceWriteOffBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  amountNpr: DecimalString,
  reason: PeopleReasonSchema,
});
export type AdvanceWriteOffBody = z.infer<typeof AdvanceWriteOffBodySchema>;

export const LinkClaimAdvanceBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  advanceId: peopleId.nullable(),
});
export type LinkClaimAdvanceBody = z.infer<typeof LinkClaimAdvanceBodySchema>;

export const AdvanceLedgerEntryDtoSchema = z.strictObject({
  id: peopleId,
  advanceId: peopleId,
  entryKind: AdvanceLedgerEntryKindSchema,
  amountNpr: DecimalString,
  sourceType: AdvanceLedgerSourceTypeSchema,
  sourceId: peopleId,
  entryDate: peopleDate,
  note: z.string().nullable(),
  createdBy: peopleId.nullable(),
  createdAt: peopleDateTime,
});
export type AdvanceLedgerEntryDto = z.infer<typeof AdvanceLedgerEntryDtoSchema>;

export const ListTravelAdvancesQuerySchema = z.strictObject({
  view: z.enum(['mine', 'team', 'all']).optional(),
  employeeId: peopleId.optional(),
  status: multi(TravelAdvanceStatusSchema).optional(),
  overdue: z.literal('true').optional(),
  ...limitOffset({ max: 200, fallback: 50 }),
});
export type ListTravelAdvancesQuery = z.infer<typeof ListTravelAdvancesQuerySchema>;

export const TravelAdvanceDtoSchema = z.strictObject({
  id: peopleId,
  number: z.string(),
  employeeId: peopleId,
  purpose: z.string(),
  destination: z.string(),
  tripStart: peopleDate,
  tripEnd: peopleDate,
  currency: CurrencySchema,
  amount: DecimalString,
  fxRate: z.string(),
  fxRateDate: peopleDate,
  fxRateSource: z.string(),
  amountNpr: DecimalString,
  costCenterId: peopleId,
  projectId: peopleId.nullable(),
  settlementDueDate: peopleDate.nullable(),
  overPolicy: z.boolean(),
  status: TravelAdvanceStatusSchema,
  approvalRequestId: peopleId.nullable(),
  filedBy: peopleId,
  submittedAt: peopleDateTime.nullable(),
  approvedAt: peopleDateTime.nullable(),
  disbursedAt: peopleDateTime.nullable(),
  settledAt: peopleDateTime.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  employee: EmployeeRefDtoSchema,
  outstandingNpr: DecimalString,
  overdue: z.boolean(),
  entries: z.array(AdvanceLedgerEntryDtoSchema),
  claims: z.array(
    z.strictObject({
      id: peopleId,
      number: z.string(),
      status: ExpenseClaimStatusSchema,
      reimbursableNpr: DecimalString,
    }),
  ),
  openHandoffKinds: z.array(ExpenseHandoffKindSchema),
  writeOffEnabled: z.boolean(),
});
export type TravelAdvanceDto = z.infer<typeof TravelAdvanceDtoSchema>;

export const AdvanceOutstandingQuerySchema = z.strictObject({ asOf: peopleDate.optional() });
export type AdvanceOutstandingQuery = z.infer<typeof AdvanceOutstandingQuerySchema>;

export const AdvanceOutstandingDtoSchema = z.strictObject({
  asOf: peopleDate,
  totalNpr: DecimalString,
  buckets: z.array(z.strictObject({ bucket: z.string(), amountNpr: DecimalString })),
  rows: z.array(
    z.strictObject({
      advanceId: peopleId,
      number: z.string(),
      employee: EmployeeRefDtoSchema,
      outstandingNpr: DecimalString,
      settlementDueDate: peopleDate.nullable(),
      daysOverdue: z.number().int(),
      bucket: z.string(),
    }),
  ),
});
export type AdvanceOutstandingDto = z.infer<typeof AdvanceOutstandingDtoSchema>;

/** What every approver of an advance may see (parts/design-people.md:473: amounts and purpose). */
export const TravelAdvanceApprovalSnapshotSchema = z.strictObject({
  employeeName: z.string(),
  purpose: z.string(),
  destination: z.string(),
  tripStart: peopleDate,
  tripEnd: peopleDate,
  currency: CurrencySchema,
  amount: z.string(),
  amountNpr: z.string(),
});
export type TravelAdvanceApprovalSnapshot = z.infer<typeof TravelAdvanceApprovalSnapshotSchema>;
