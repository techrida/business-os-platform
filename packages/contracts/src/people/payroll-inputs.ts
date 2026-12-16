// Payroll-input register (P7 H23). names/people/api.md section 14.
import { z } from 'zod';

import { DecimalString } from '../money.js';
import { PeriodReopenScopeSchema } from './attendance-periods.js';
import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  PeopleQuantitySchema,
  PeopleReasonSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

export const PAYROLL_MANUAL_INPUT_KINDS = ['deduction', 'addition'] as const;
export const PAYROLL_MANUAL_INPUT_STATUSES = ['draft', 'approved', 'cancelled'] as const;
export const PAYROLL_REGISTER_STATUSES = ['draft', 'locked', 'superseded'] as const;
export const PAYROLL_INPUT_LINE_KINDS = [
  'period_days',
  'working_days',
  'present_days',
  'paid_leave_days',
  'unpaid_leave_days',
  'absent_days',
  'late_minutes',
  'overtime_minutes',
  'worked_non_working_days',
  'advance_recovery',
  'manual_deduction',
  'manual_addition',
  'prior_period_adjustment',
] as const;
export const PAYROLL_INPUT_LINE_UNITS = ['days', 'minutes', 'npr'] as const;
export const PAYROLL_INPUT_SOURCE_TYPES = [
  'attendance_period',
  'expense_payment_handoff',
  'payroll_manual_input',
  'attendance_correction',
] as const;
export const PAYROLL_INPUT_EXCEPTION_CODES = [
  'attendance_incomplete',
  'pending_leave',
  'pending_correction',
  'unmapped_punches',
  'no_shift',
  'no_join_date',
  'calendar_unpublished',
  'advance_overdue',
] as const;
export const PAYROLL_INPUT_EXCEPTION_SEVERITIES = ['blocker', 'warning'] as const;

export const PayrollManualInputKindSchema = z.enum(PAYROLL_MANUAL_INPUT_KINDS);
export const PayrollManualInputStatusSchema = z.enum(PAYROLL_MANUAL_INPUT_STATUSES);
export const PayrollRegisterStatusSchema = z.enum(PAYROLL_REGISTER_STATUSES);
export const PayrollInputLineKindSchema = z.enum(PAYROLL_INPUT_LINE_KINDS);
export const PayrollInputLineUnitSchema = z.enum(PAYROLL_INPUT_LINE_UNITS);
export const PayrollInputSourceTypeSchema = z.enum(PAYROLL_INPUT_SOURCE_TYPES);
export const PayrollInputExceptionCodeSchema = z.enum(PAYROLL_INPUT_EXCEPTION_CODES);
export const PayrollInputExceptionSeveritySchema = z.enum(PAYROLL_INPUT_EXCEPTION_SEVERITIES);
export type PayrollManualInputKind = z.infer<typeof PayrollManualInputKindSchema>;
export type PayrollRegisterStatus = z.infer<typeof PayrollRegisterStatusSchema>;
export type PayrollInputLineKind = z.infer<typeof PayrollInputLineKindSchema>;
export type PayrollInputExceptionCode = z.infer<typeof PayrollInputExceptionCodeSchema>;

export const CreatePayrollManualInputBodySchema = z.strictObject({
  employeeId: peopleId,
  periodId: peopleId,
  kind: PayrollManualInputKindSchema,
  amountNpr: DecimalString,
  reason: PeopleReasonSchema,
});
export type CreatePayrollManualInputBody = z.infer<typeof CreatePayrollManualInputBodySchema>;

export const UpdatePayrollManualInputBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  input: z.strictObject({
    kind: PayrollManualInputKindSchema.optional(),
    amountNpr: DecimalString.optional(),
    reason: PeopleReasonSchema.optional(),
  }),
});
export type UpdatePayrollManualInputBody = z.infer<typeof UpdatePayrollManualInputBodySchema>;

export const ListPayrollManualInputsQuerySchema = z.strictObject({
  periodId: peopleId.optional(),
  status: PayrollManualInputStatusSchema.optional(),
});
export type ListPayrollManualInputsQuery = z.infer<typeof ListPayrollManualInputsQuerySchema>;

export const PayrollManualInputDtoSchema = z.strictObject({
  id: peopleId,
  employeeId: peopleId,
  periodId: peopleId,
  kind: PayrollManualInputKindSchema,
  amountNpr: DecimalString,
  reason: z.string(),
  status: PayrollManualInputStatusSchema,
  enteredBy: peopleId,
  approvedBy: peopleId.nullable(),
  approvedAt: peopleDateTime.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  employee: EmployeeRefDtoSchema,
});
export type PayrollManualInputDto = z.infer<typeof PayrollManualInputDtoSchema>;

export const BuildPayrollRegisterBodySchema = z.strictObject({ periodId: peopleId });
export type BuildPayrollRegisterBody = z.infer<typeof BuildPayrollRegisterBodySchema>;

export const ListPayrollRegistersQuerySchema = z.strictObject({
  periodId: peopleId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListPayrollRegistersQuery = z.infer<typeof ListPayrollRegistersQuerySchema>;

export const PayrollInputLineDtoSchema = z.strictObject({
  id: peopleId,
  registerId: peopleId,
  employeeId: peopleId,
  kind: z.string(),
  quantity: PeopleQuantitySchema.nullable(),
  unit: PayrollInputLineUnitSchema,
  amountNpr: DecimalString.nullable(),
  sourceType: PayrollInputSourceTypeSchema,
  sourceId: peopleId.nullable(),
  sourceSnapshot: z.record(z.string(), z.unknown()),
  note: z.string().nullable(),
  createdAt: peopleDateTime,
  employee: EmployeeRefDtoSchema,
});
export type PayrollInputLineDto = z.infer<typeof PayrollInputLineDtoSchema>;

export const PayrollInputExceptionDtoSchema = z.strictObject({
  id: peopleId,
  registerId: peopleId,
  employeeId: peopleId.nullable(),
  code: PayrollInputExceptionCodeSchema,
  severity: PayrollInputExceptionSeveritySchema,
  detail: z.string(),
  waivedBy: peopleId.nullable(),
  waivedAt: peopleDateTime.nullable(),
  waiveReason: z.string().nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  employee: EmployeeRefDtoSchema.nullable(),
});
export type PayrollInputExceptionDto = z.infer<typeof PayrollInputExceptionDtoSchema>;

export const WaivePayrollExceptionBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  reason: PeopleReasonSchema,
});
export type WaivePayrollExceptionBody = z.infer<typeof WaivePayrollExceptionBodySchema>;

export const RegisterReopenRequestBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  scope: PeriodReopenScopeSchema,
  reason: PeopleReasonSchema,
});
export type RegisterReopenRequestBody = z.infer<typeof RegisterReopenRequestBodySchema>;

export const PayrollRegisterDtoSchema = z.strictObject({
  id: peopleId,
  periodId: peopleId,
  versionNo: z.number().int(),
  status: PayrollRegisterStatusSchema,
  builtAt: peopleDateTime,
  builtBy: peopleId,
  lockedAt: peopleDateTime.nullable(),
  lockedBy: peopleId.nullable(),
  sourceDigest: z.string().nullable(),
  reopenReason: z.string().nullable(),
  consumedRefId: peopleId.nullable(),
  consumedAt: peopleDateTime.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  periodLabel: z.string(),
  periodStart: peopleDate,
  periodEnd: peopleDate,
  employees: z.number().int(),
  openBlockers: z.number().int(),
  consumed: z.boolean(),
  builtByName: z.string(),
  lockedByName: z.string().nullable(),
});
export type PayrollRegisterDto = z.infer<typeof PayrollRegisterDtoSchema>;

export const PayrollRegisterDetailDtoSchema = PayrollRegisterDtoSchema.extend({
  lines: z.array(PayrollInputLineDtoSchema),
  exceptions: z.array(PayrollInputExceptionDtoSchema),
});
export type PayrollRegisterDetailDto = z.infer<typeof PayrollRegisterDetailDtoSchema>;
