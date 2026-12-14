// Payment handoffs (P7 unit H15; H01 placed the file). H14's ExpenseClaimDtoSchema names ExpenseHandoffStatusSchema.
import { z } from 'zod';

import { DecimalString } from '../money.js';
import { limitOffset, multi } from '../list-query.js';
import { EmployeeRefDtoSchema, peopleDateTime, peopleId } from './common.js';

export const EXPENSE_HANDOFF_KINDS = [
  'expense_reimbursement',
  'advance_disbursement',
  'advance_refund_due',
  'advance_payroll_recovery',
] as const;
export const EXPENSE_HANDOFF_SOURCE_TYPES = ['expense_claim', 'travel_advance'] as const;
export const EXPENSE_HANDOFF_DIRECTIONS = ['pay_employee', 'collect_from_employee'] as const;
export const EXPENSE_HANDOFF_STATUSES = ['open', 'picked', 'done', 'cancelled'] as const;
export const ExpenseHandoffKindSchema = z.enum(EXPENSE_HANDOFF_KINDS);
export const ExpenseHandoffSourceTypeSchema = z.enum(EXPENSE_HANDOFF_SOURCE_TYPES);
export const ExpenseHandoffDirectionSchema = z.enum(EXPENSE_HANDOFF_DIRECTIONS);
export const ExpenseHandoffStatusSchema = z.enum(EXPENSE_HANDOFF_STATUSES);
export type ExpenseHandoffKind = z.infer<typeof ExpenseHandoffKindSchema>;
export type ExpenseHandoffStatus = z.infer<typeof ExpenseHandoffStatusSchema>;

export const ListExpenseHandoffsQuerySchema = z.strictObject({
  status: multi(ExpenseHandoffStatusSchema),
  kind: multi(ExpenseHandoffKindSchema),
  employeeId: peopleId.optional(),
  ...limitOffset({ max: 200, fallback: 50 }),
});
export type ListExpenseHandoffsQuery = z.infer<typeof ListExpenseHandoffsQuerySchema>;

export const ExpenseHandoffDtoSchema = z.strictObject({
  id: peopleId,
  kind: ExpenseHandoffKindSchema,
  sourceType: ExpenseHandoffSourceTypeSchema,
  sourceId: peopleId,
  employeeId: peopleId,
  direction: ExpenseHandoffDirectionSchema,
  amountNpr: DecimalString,
  status: ExpenseHandoffStatusSchema,
  financeRefId: peopleId.nullable(),
  financeReference: z.string().nullable(),
  pickedAt: peopleDateTime.nullable(),
  doneAt: peopleDateTime.nullable(),
  cancelledAt: peopleDateTime.nullable(),
  reopenCount: z.number().int().min(0),
  reopenReason: z.string().nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  employee: EmployeeRefDtoSchema,
  sourceNumber: z.string(),
});
export type ExpenseHandoffDto = z.infer<typeof ExpenseHandoffDtoSchema>;
