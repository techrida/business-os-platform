// Expense categories, limits and claims (P7 unit H14). Money is a decimal string with 2 places; NPR figures are
// computed by the API from the dated FX rate. Pure: no I/O.
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { CurrencySchema, DecimalString, RateString } from '../money.js';
import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';
import { ExpenseHandoffStatusSchema } from './expenses-handoffs.js';

export const EXPENSE_CATEGORY_STATUSES = ['active', 'retired'] as const;
export const EXPENSE_LIMIT_BASES = ['per_claim', 'per_day', 'per_month'] as const;
export const EXPENSE_LIMIT_BREACH_ACTIONS = ['block', 'escalate'] as const;
export const EXPENSE_CLAIM_STATUSES = [
  'draft',
  'submitted',
  'returned',
  'rejected',
  'cancelled',
  'approved',
  'settled',
  'paid',
] as const;
export const EXPENSE_PAYMENT_METHODS = [
  'cash',
  'personal_card',
  'bank_transfer',
  'wallet',
  'company_paid',
] as const;
export const EXPENSE_POLICY_FLAGS = [
  'receipt_missing',
  'over_limit_block',
  'over_limit_escalate',
] as const;
export const ExpenseCategoryStatusSchema = z.enum(EXPENSE_CATEGORY_STATUSES);
export const ExpenseLimitBasisSchema = z.enum(EXPENSE_LIMIT_BASES);
export const ExpenseLimitBreachActionSchema = z.enum(EXPENSE_LIMIT_BREACH_ACTIONS);
export const ExpenseClaimStatusSchema = z.enum(EXPENSE_CLAIM_STATUSES);
export const ExpensePaymentMethodSchema = z.enum(EXPENSE_PAYMENT_METHODS);
export const ExpensePolicyFlagSchema = z.enum(EXPENSE_POLICY_FLAGS);
export type ExpenseClaimStatus = z.infer<typeof ExpenseClaimStatusSchema>;
export type ExpensePaymentMethod = z.infer<typeof ExpensePaymentMethodSchema>;
export type ExpensePolicyFlag = z.infer<typeof ExpensePolicyFlagSchema>;
export type ExpenseLimitBasis = z.infer<typeof ExpenseLimitBasisSchema>;
export type ExpenseLimitBreachAction = z.infer<typeof ExpenseLimitBreachActionSchema>;

/** A positive amount with at most 2 decimals (DecimalString also allows a sign and 0). Checked on the string, not Number. */
const PositiveMoney = DecimalString.refine(
  (v) => /^\+?\d+(\.\d+)?$/.test(v) && /[1-9]/.test(v),
  'must be above 0',
);
const NonNegativeMoney = DecimalString.refine((v) => !v.startsWith('-'), 'must not be negative');

export const CreateExpenseCategoryBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  expenseAccountId: peopleId,
  receiptRequired: z.boolean(),
  receiptExemptBelowNpr: PositiveMoney.nullable().optional(),
});
export type CreateExpenseCategoryBody = z.infer<typeof CreateExpenseCategoryBodySchema>;
export const UpdateExpenseCategoryBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  category: CreateExpenseCategoryBodySchema.partial().extend({
    status: ExpenseCategoryStatusSchema.optional(),
  }),
});
export type UpdateExpenseCategoryBody = z.infer<typeof UpdateExpenseCategoryBodySchema>;
export const ExpenseCategoryDtoSchema = z.strictObject({
  id: peopleId,
  name: z.string(),
  expenseAccountId: peopleId,
  receiptRequired: z.boolean(),
  receiptExemptBelowNpr: DecimalString.nullable(),
  status: ExpenseCategoryStatusSchema,
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  expenseAccountName: z.string(),
});
export type ExpenseCategoryDto = z.infer<typeof ExpenseCategoryDtoSchema>;

export const CreateExpenseLimitBodySchema = z.strictObject({
  categoryId: peopleId.nullable().optional(),
  roleKey: z.string().nullable().optional(),
  departmentId: peopleId.nullable().optional(),
  projectId: peopleId.nullable().optional(),
  basis: ExpenseLimitBasisSchema,
  limitNpr: PositiveMoney,
  onBreach: ExpenseLimitBreachActionSchema,
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable().optional(),
});
export type CreateExpenseLimitBody = z.infer<typeof CreateExpenseLimitBodySchema>;
export const UpdateExpenseLimitBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  limit: CreateExpenseLimitBodySchema.partial(),
});
export type UpdateExpenseLimitBody = z.infer<typeof UpdateExpenseLimitBodySchema>;
export const ExpenseLimitDtoSchema = z.strictObject({
  id: peopleId,
  categoryId: peopleId.nullable(),
  roleKey: z.string().nullable(),
  departmentId: peopleId.nullable(),
  projectId: peopleId.nullable(),
  basis: ExpenseLimitBasisSchema,
  limitNpr: DecimalString,
  onBreach: ExpenseLimitBreachActionSchema,
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
});
export type ExpenseLimitDto = z.infer<typeof ExpenseLimitDtoSchema>;

export const CreateExpenseClaimBodySchema = z.strictObject({
  employeeId: peopleId.optional(),
  purpose: z.string().trim().min(1).max(500),
  costCenterId: peopleId,
  projectId: peopleId.nullable().optional(),
});
export type CreateExpenseClaimBody = z.infer<typeof CreateExpenseClaimBodySchema>;
export const UpdateExpenseClaimBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  claim: z.strictObject({
    purpose: z.string().trim().min(1).max(500).optional(),
    costCenterId: peopleId.optional(),
    projectId: peopleId.nullable().optional(),
  }),
});
export type UpdateExpenseClaimBody = z.infer<typeof UpdateExpenseClaimBodySchema>;

export const ExpenseClaimLineInputSchema = z.strictObject({
  id: peopleId.optional(),
  expenseDate: peopleDate,
  categoryId: peopleId,
  merchant: z.string().trim().max(200).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  paymentMethod: ExpensePaymentMethodSchema,
  currency: CurrencySchema,
  amount: PositiveMoney,
  taxAmount: NonNegativeMoney,
  costCenterId: peopleId.nullable().optional(),
  projectId: peopleId.nullable().optional(),
  receiptDocumentIds: z.array(peopleId).max(10),
});
export type ExpenseClaimLineInput = z.infer<typeof ExpenseClaimLineInputSchema>;
export const PutExpenseClaimLinesBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  lines: z.array(ExpenseClaimLineInputSchema).max(100),
});
export type PutExpenseClaimLinesBody = z.infer<typeof PutExpenseClaimLinesBodySchema>;

export const ExpenseClaimLineDtoSchema = z.strictObject({
  id: peopleId,
  claimId: peopleId,
  lineNo: z.number().int(),
  expenseDate: peopleDate,
  categoryId: peopleId,
  merchant: z.string().nullable(),
  description: z.string().nullable(),
  paymentMethod: ExpensePaymentMethodSchema,
  currency: CurrencySchema,
  amount: DecimalString,
  taxAmount: DecimalString,
  fxRate: RateString,
  fxRateDate: peopleDate,
  fxRateSource: z.string(),
  amountNpr: DecimalString,
  costCenterId: peopleId.nullable(),
  projectId: peopleId.nullable(),
  reimbursable: z.boolean(),
  policyFlags: z.array(ExpensePolicyFlagSchema),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  categoryName: z.string(),
  receiptDocumentIds: z.array(peopleId),
});
export type ExpenseClaimLineDto = z.infer<typeof ExpenseClaimLineDtoSchema>;

export const ExpenseClaimPreviewDtoSchema = z.strictObject({
  totalNpr: DecimalString,
  reimbursableNpr: DecimalString,
  overPolicy: z.boolean(),
  lines: z.array(
    z.strictObject({
      lineId: peopleId,
      amountNpr: DecimalString,
      policyFlags: z.array(ExpensePolicyFlagSchema),
    }),
  ),
  blockers: z.array(z.string()),
});
export type ExpenseClaimPreviewDto = z.infer<typeof ExpenseClaimPreviewDtoSchema>;

export const ListExpenseClaimsQuerySchema = z.strictObject({
  view: z.enum(['mine', 'team', 'all']).optional(),
  employeeId: peopleId.optional(),
  status: multi(ExpenseClaimStatusSchema),
  from: peopleDate.optional(),
  to: peopleDate.optional(),
  q: searchParam,
  ...limitOffset({ max: 200, fallback: 50 }),
});
export type ListExpenseClaimsQuery = z.infer<typeof ListExpenseClaimsQuerySchema>;

export const ExpenseClaimListItemDtoSchema = z.strictObject({
  id: peopleId,
  number: z.string(),
  employee: EmployeeRefDtoSchema,
  purpose: z.string(),
  totalNpr: DecimalString,
  payableNpr: DecimalString,
  status: ExpenseClaimStatusSchema,
  overPolicy: z.boolean(),
  submittedAt: peopleDateTime.nullable(),
  version: z.number().int(),
});
export type ExpenseClaimListItemDto = z.infer<typeof ExpenseClaimListItemDtoSchema>;

export const ExpenseClaimDtoSchema = z.strictObject({
  id: peopleId,
  number: z.string(),
  employeeId: peopleId,
  purpose: z.string(),
  costCenterId: peopleId,
  projectId: peopleId.nullable(),
  advanceId: peopleId.nullable(),
  totalNpr: DecimalString,
  reimbursableNpr: DecimalString,
  advanceAppliedNpr: DecimalString,
  payableNpr: DecimalString,
  overPolicy: z.boolean(),
  status: ExpenseClaimStatusSchema,
  approvalRequestId: peopleId.nullable(),
  filedBy: peopleId,
  submittedAt: peopleDateTime.nullable(),
  approvedAt: peopleDateTime.nullable(),
  paidAt: peopleDateTime.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  employee: EmployeeRefDtoSchema,
  lines: z.array(ExpenseClaimLineDtoSchema),
  advanceNumber: z.string().nullable(),
  handoffStatus: ExpenseHandoffStatusSchema.nullable(),
});
export type ExpenseClaimDto = z.infer<typeof ExpenseClaimDtoSchema>;

/** The approval facts of an expense claim (H15) and of a travel advance (H16). */
export const ExpenseApprovalFactsSchema = z.strictObject({
  lineManagerUserId: peopleId.nullable(),
  amountNpr: z.string(),
  band: z.enum(['none', 'management', 'founder']),
  overPolicy: z.boolean(),
});
export type ExpenseApprovalFacts = z.infer<typeof ExpenseApprovalFactsSchema>;

/** The approval request's frozen snapshot of a claim. */
export const ExpenseApprovalSnapshotSchema = z.strictObject({
  employeeName: z.string(),
  purpose: z.string(),
  totalNpr: z.string(),
  payableNpr: z.string(),
  lines: z.array(z.strictObject({ categoryName: z.string(), amountNpr: z.string() })),
});
export type ExpenseApprovalSnapshot = z.infer<typeof ExpenseApprovalSnapshotSchema>;
