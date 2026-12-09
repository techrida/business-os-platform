// Leave types, rules, leave years, balances and accrual runs (P7 unit H11). Days are 2-place strings.
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  PeopleQuantitySchema,
  PeopleReasonSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';
import { EmployeeGenderSchema, EmploymentTypeSchema } from './employees.js';

export const LEAVE_TYPE_STATUSES = ['draft', 'active', 'retired'] as const;
export const LEAVE_TYPE_KEYS = [
  'annual',
  'sick',
  'casual',
  'maternity',
  'paternity',
  'bereavement',
  'unpaid',
  'compensatory',
  'other',
] as const;
export const LEAVE_ACCRUAL_METHODS = ['none', 'upfront_yearly', 'monthly'] as const;
export const LEAVE_PAYROLL_IMPACTS = ['none', 'unpaid_deduction'] as const;
export const LEAVE_YEAR_BASES = ['fiscal_year', 'bs_calendar_year'] as const;
export const LEAVE_YEAR_STATUSES = ['open', 'closed'] as const;
export const LEAVE_BALANCE_ENTRY_KINDS = [
  'opening',
  'accrual',
  'taken',
  'returned',
  'carry_forward',
  'expiry',
  'adjustment',
  'comp_credit',
] as const;
export const LEAVE_BALANCE_SOURCE_TYPES = [
  'leave_request',
  'leave_accrual_run',
  'leave_year',
  'manual',
] as const;
export const LEAVE_ACCRUAL_RUN_STATUSES = ['running', 'completed'] as const;
export const LeaveTypeStatusSchema = z.enum(LEAVE_TYPE_STATUSES);
export const LeaveAccrualMethodSchema = z.enum(LEAVE_ACCRUAL_METHODS);
export const LeavePayrollImpactSchema = z.enum(LEAVE_PAYROLL_IMPACTS);
export const LeaveYearBasisSchema = z.enum(LEAVE_YEAR_BASES);
export const LeaveYearStatusSchema = z.enum(LEAVE_YEAR_STATUSES);
export const LeaveBalanceEntryKindSchema = z.enum(LEAVE_BALANCE_ENTRY_KINDS);
export const LeaveBalanceSourceTypeSchema = z.enum(LEAVE_BALANCE_SOURCE_TYPES);
export const LeaveAccrualRunStatusSchema = z.enum(LEAVE_ACCRUAL_RUN_STATUSES);
export type LeaveTypeStatus = z.infer<typeof LeaveTypeStatusSchema>;
export type LeaveAccrualMethod = z.infer<typeof LeaveAccrualMethodSchema>;
export type LeaveYearBasis = z.infer<typeof LeaveYearBasisSchema>;
export type LeaveBalanceEntryKind = z.infer<typeof LeaveBalanceEntryKindSchema>;

/** Days not below zero, as a 2-place string. */
const NonNegativeDays = PeopleQuantitySchema.refine(
  (v) => !v.startsWith('-'),
  'must not be negative',
);
const NonNegativeInt = z.number().int().min(0);

export const LeaveEligibilitySchema = z.strictObject({
  genders: z.array(EmployeeGenderSchema).optional(),
  employmentTypes: z.array(EmploymentTypeSchema).optional(),
  minServiceDays: z.number().int().min(0).optional(),
});
export type LeaveEligibility = z.infer<typeof LeaveEligibilitySchema>;

export const LeavePolicyInputSchema = z.strictObject({
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable().optional(),
  accrualMethod: LeaveAccrualMethodSchema,
  accrualDays: NonNegativeDays.nullable().optional(),
  maxBalanceDays: NonNegativeDays.nullable().optional(),
  carryForwardCapDays: NonNegativeDays.nullable().optional(),
  carryForwardExpiryMonths: NonNegativeInt.nullable().optional(),
  eligibility: LeaveEligibilitySchema,
  evidenceAfterDays: NonNegativeInt.nullable().optional(),
  maxConsecutiveDays: NonNegativeInt.nullable().optional(),
  allowHalfDay: z.boolean(),
  allowNegative: z.boolean(),
  negativeLimitDays: NonNegativeDays.nullable().optional(),
  countNonWorkingDays: z.boolean(),
  payrollImpact: LeavePayrollImpactSchema,
});
export type LeavePolicyInput = z.infer<typeof LeavePolicyInputSchema>;

export const LeavePolicyDtoSchema = z.strictObject({
  id: peopleId,
  leaveTypeId: peopleId,
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable(),
  accrualMethod: LeaveAccrualMethodSchema,
  accrualDays: PeopleQuantitySchema.nullable(),
  maxBalanceDays: PeopleQuantitySchema.nullable(),
  carryForwardCapDays: PeopleQuantitySchema.nullable(),
  carryForwardExpiryMonths: z.number().int().nullable(),
  eligibility: LeaveEligibilitySchema,
  evidenceAfterDays: z.number().int().nullable(),
  maxConsecutiveDays: z.number().int().nullable(),
  allowHalfDay: z.boolean(),
  allowNegative: z.boolean(),
  negativeLimitDays: PeopleQuantitySchema.nullable(),
  countNonWorkingDays: z.boolean(),
  payrollImpact: LeavePayrollImpactSchema,
  confirmedAt: peopleDateTime.nullable(),
  confirmedBy: peopleId.nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  confirmed: z.boolean(),
});
export type LeavePolicyDto = z.infer<typeof LeavePolicyDtoSchema>;

export const CreateLeaveTypeBodySchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  name: z.string().trim().min(1).max(120),
  paid: z.boolean(),
  sensitive: z.boolean(),
});
export type CreateLeaveTypeBody = z.infer<typeof CreateLeaveTypeBodySchema>;
export const UpdateLeaveTypeBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  type: z.strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    paid: z.boolean().optional(),
    sensitive: z.boolean().optional(),
  }),
});
export type UpdateLeaveTypeBody = z.infer<typeof UpdateLeaveTypeBodySchema>;
export const CreateLeavePolicyBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  policy: LeavePolicyInputSchema,
});
export type CreateLeavePolicyBody = z.infer<typeof CreateLeavePolicyBodySchema>;

export const LeaveTypeDtoSchema = z.strictObject({
  id: peopleId,
  key: z.string(),
  name: z.string(),
  paid: z.boolean(),
  sensitive: z.boolean(),
  status: LeaveTypeStatusSchema,
  confirmedAt: peopleDateTime.nullable(),
  confirmedBy: peopleId.nullable(),
  createdBy: peopleId.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  confirmed: z.boolean(),
  policies: z.array(LeavePolicyDtoSchema),
  policyInForce: LeavePolicyDtoSchema.nullable(),
});
export type LeaveTypeDto = z.infer<typeof LeaveTypeDtoSchema>;

export const CreateLeaveYearBodySchema = z.strictObject({
  label: z.string().trim().min(1).max(40),
  startDate: peopleDate,
  endDate: peopleDate,
});
export type CreateLeaveYearBody = z.infer<typeof CreateLeaveYearBodySchema>;
export const LeaveYearDtoSchema = z.strictObject({
  id: peopleId,
  label: z.string(),
  startDate: peopleDate,
  endDate: peopleDate,
  basis: LeaveYearBasisSchema,
  status: LeaveYearStatusSchema,
  closedAt: peopleDateTime.nullable(),
  closedBy: peopleId.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
});
export type LeaveYearDto = z.infer<typeof LeaveYearDtoSchema>;

export const ListLeaveBalancesQuerySchema = z.strictObject({
  employeeId: peopleId.optional(),
  leaveYearId: peopleId.optional(),
  ...limitOffset({ max: 500, fallback: 200 }),
});
export type ListLeaveBalancesQuery = z.infer<typeof ListLeaveBalancesQuerySchema>;
export const LeaveBalanceDtoSchema = z.strictObject({
  employee: EmployeeRefDtoSchema,
  leaveTypeId: peopleId,
  leaveTypeName: z.string(),
  leaveYearId: peopleId,
  leaveYearLabel: z.string(),
  balanceDays: PeopleQuantitySchema,
  accruedDays: PeopleQuantitySchema,
  takenDays: PeopleQuantitySchema,
  pendingDays: PeopleQuantitySchema,
});
export type LeaveBalanceDto = z.infer<typeof LeaveBalanceDtoSchema>;

export const ListLeaveBalanceEntriesQuerySchema = z.strictObject({
  leaveTypeId: peopleId.optional(),
  leaveYearId: peopleId.optional(),
});
export type ListLeaveBalanceEntriesQuery = z.infer<typeof ListLeaveBalanceEntriesQuerySchema>;
export const LeaveBalanceEntryDtoSchema = z.strictObject({
  id: peopleId,
  employeeId: peopleId,
  leaveTypeId: peopleId,
  leaveYearId: peopleId,
  entryKind: LeaveBalanceEntryKindSchema,
  days: PeopleQuantitySchema,
  effectiveDate: peopleDate,
  sourceType: LeaveBalanceSourceTypeSchema,
  sourceId: peopleId,
  note: z.string().nullable(),
  createdBy: peopleId.nullable(),
  createdAt: peopleDateTime,
});
export type LeaveBalanceEntryDto = z.infer<typeof LeaveBalanceEntryDtoSchema>;

export const CreateLeaveAdjustmentBodySchema = z.strictObject({
  employeeId: peopleId,
  leaveTypeId: peopleId,
  leaveYearId: peopleId,
  entryKind: z.enum(['opening', 'adjustment', 'comp_credit']),
  days: PeopleQuantitySchema,
  effectiveDate: peopleDate,
  note: PeopleReasonSchema,
});
export type CreateLeaveAdjustmentBody = z.infer<typeof CreateLeaveAdjustmentBodySchema>;

export const RunLeaveAccrualBodySchema = z.strictObject({
  periodStart: peopleDate,
  periodEnd: peopleDate,
});
export type RunLeaveAccrualBody = z.infer<typeof RunLeaveAccrualBodySchema>;
export const LeaveAccrualRunDtoSchema = z.strictObject({
  id: peopleId,
  periodStart: peopleDate,
  periodEnd: peopleDate,
  status: LeaveAccrualRunStatusSchema,
  employeesCount: z.number().int(),
  ranAt: peopleDateTime,
  ranBy: peopleId.nullable(),
  createdAt: peopleDateTime,
});
export type LeaveAccrualRunDto = z.infer<typeof LeaveAccrualRunDtoSchema>;
