// Shifts and shift assignments (P7 unit H19). Times are Kathmandu wall times 'HH:mm'. Pure: no I/O.
import { z } from 'zod';

import {
  EmployeeRefDtoSchema,
  IsoWeekdaySchema,
  PeopleExpectedVersionSchema,
  PeopleTimeSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

export const SHIFT_STATUSES = ['active', 'retired'] as const;
export const ShiftStatusSchema = z.enum(SHIFT_STATUSES);
export type ShiftStatus = z.infer<typeof ShiftStatusSchema>;

const Minutes = z.number().int().min(0).max(1440);

export const ShiftInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  startTime: PeopleTimeSchema,
  endTime: PeopleTimeSchema,
  breakMinutes: Minutes,
  graceInMinutes: Minutes,
  graceOutMinutes: Minutes,
  fullDayMinutes: Minutes,
  halfDayMinutes: Minutes,
  overtimeAfterMinutes: Minutes.nullable().optional(),
});
export type ShiftInput = z.infer<typeof ShiftInputSchema>;

export const CreateShiftBodySchema = ShiftInputSchema;
export type CreateShiftBody = z.infer<typeof CreateShiftBodySchema>;

export const UpdateShiftBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  shift: ShiftInputSchema.partial().extend({ status: ShiftStatusSchema.optional() }),
});
export type UpdateShiftBody = z.infer<typeof UpdateShiftBodySchema>;

export const ShiftDtoSchema = z.strictObject({
  id: peopleId,
  name: z.string(),
  startTime: PeopleTimeSchema,
  endTime: PeopleTimeSchema,
  crossesMidnight: z.boolean(),
  breakMinutes: z.number().int(),
  graceInMinutes: z.number().int(),
  graceOutMinutes: z.number().int(),
  fullDayMinutes: z.number().int(),
  halfDayMinutes: z.number().int(),
  overtimeAfterMinutes: z.number().int().nullable(),
  status: ShiftStatusSchema,
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
});
export type ShiftDto = z.infer<typeof ShiftDtoSchema>;

export const CreateShiftAssignmentBodySchema = z.strictObject({
  employeeId: peopleId.nullable().optional(),
  shiftId: peopleId,
  weekdays: z.array(IsoWeekdaySchema).min(1),
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable().optional(),
});
export type CreateShiftAssignmentBody = z.infer<typeof CreateShiftAssignmentBodySchema>;

export const UpdateShiftAssignmentBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  assignment: z.strictObject({
    weekdays: z.array(IsoWeekdaySchema).min(1).optional(),
    effectiveFrom: peopleDate.optional(),
    effectiveTo: peopleDate.nullable().optional(),
  }),
});
export type UpdateShiftAssignmentBody = z.infer<typeof UpdateShiftAssignmentBodySchema>;

export const ListShiftAssignmentsQuerySchema = z.strictObject({
  employeeId: peopleId.optional(),
});
export type ListShiftAssignmentsQuery = z.infer<typeof ListShiftAssignmentsQuerySchema>;

export const ShiftAssignmentDtoSchema = z.strictObject({
  id: peopleId,
  employeeId: peopleId.nullable(),
  shiftId: peopleId,
  weekdays: z.array(IsoWeekdaySchema),
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  shiftName: z.string(),
  employee: EmployeeRefDtoSchema.nullable(),
});
export type ShiftAssignmentDto = z.infer<typeof ShiftAssignmentDtoSchema>;
