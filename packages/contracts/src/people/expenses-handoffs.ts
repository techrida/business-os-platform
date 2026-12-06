// People contracts: expenses-handoffs.ts. Filled by H15 (plan names/people/api.md section 2c); the four value lists are here first for H14.
import { z } from 'zod';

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
