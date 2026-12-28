// Positions, dated position and manager rows, and the reporting line (P7 unit H03; plan names/people/api.md 5c).
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  PeopleReasonSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

/** The request fact every People approval subject sets at submit (H12, H15, H16, H22; H08 for timesheets). */
export const LINE_MANAGER_FACT = 'lineManagerUserId' as const;
/** The id of the first step of every People workflow (PEOPLE_LINE_MANAGER_STEP, access-catalogue.ts). */
export const LINE_MANAGER_STEP_ID = 'line_manager' as const;

export const POSITION_STATUSES = ['active', 'retired'] as const;
export const PositionStatusSchema = z.enum(POSITION_STATUSES);
export type PositionStatus = z.infer<typeof PositionStatusSchema>;

export const MANAGER_ASSIGNMENT_KINDS = ['functional', 'project'] as const;
export const ManagerAssignmentKindSchema = z.enum(MANAGER_ASSIGNMENT_KINDS);
export type ManagerAssignmentKind = z.infer<typeof ManagerAssignmentKindSchema>;

export const LINE_MANAGER_SOURCES = ['manager', 'department_head', 'none'] as const;
export const LineManagerSourceSchema = z.enum(LINE_MANAGER_SOURCES);
export type LineManagerSource = z.infer<typeof LineManagerSourceSchema>;

export const PEOPLE_GAP_KINDS = [
  'no_manager',
  'no_position',
  'incomplete_record',
  'department_mismatch',
  'exited_with_login',
  'login_deactivated',
  'timesheet_route_edited',
] as const;
export const PeopleGapKindSchema = z.enum(PEOPLE_GAP_KINDS);
export type PeopleGapKind = z.infer<typeof PeopleGapKindSchema>;

export const ListPositionsQuerySchema = z.strictObject({
  q: searchParam.optional(),
  departmentId: peopleId.optional(),
  status: multi(PositionStatusSchema).optional(),
  ...limitOffset({ max: 200 }),
});
export type ListPositionsQuery = z.infer<typeof ListPositionsQuerySchema>;

export const PositionDtoSchema = z.strictObject({
  id: peopleId,
  title: z.string(),
  departmentId: peopleId,
  departmentName: z.string(),
  grade: z.string().nullable(),
  status: PositionStatusSchema,
  holders: z.number().int(),
  version: z.number().int(),
  updatedAt: peopleDateTime,
});
export type PositionDto = z.infer<typeof PositionDtoSchema>;

export const CreatePositionBodySchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
  departmentId: peopleId,
  grade: z.string().trim().max(40).nullable().optional(),
});
export type CreatePositionBody = z.infer<typeof CreatePositionBodySchema>;

export const UpdatePositionBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  position: z.strictObject({
    title: z.string().trim().min(1).max(120).optional(),
    departmentId: peopleId.optional(),
    grade: z.string().trim().max(40).nullable().optional(),
  }),
});
export type UpdatePositionBody = z.infer<typeof UpdatePositionBodySchema>;

export const CreatePositionAssignmentBodySchema = z.strictObject({
  positionId: peopleId,
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable().optional(),
  isPrimary: z.boolean(),
  note: z.string().trim().max(500).nullable().optional(),
});
export type CreatePositionAssignmentBody = z.infer<typeof CreatePositionAssignmentBodySchema>;

export const PositionAssignmentDtoSchema = z.strictObject({
  id: peopleId,
  employeeId: peopleId,
  positionId: peopleId,
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable(),
  isPrimary: z.boolean(),
  note: z.string().nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  positionTitle: z.string(),
  departmentName: z.string(),
});
export type PositionAssignmentDto = z.infer<typeof PositionAssignmentDtoSchema>;

export const EndAssignmentBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  effectiveTo: peopleDate,
  endReason: PeopleReasonSchema.optional(),
});
export type EndAssignmentBody = z.infer<typeof EndAssignmentBodySchema>;

export const CreateManagerAssignmentBodySchema = z.strictObject({
  managerEmployeeId: peopleId,
  kind: ManagerAssignmentKindSchema,
  projectId: peopleId.nullable().optional(),
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable().optional(),
});
export type CreateManagerAssignmentBody = z.infer<typeof CreateManagerAssignmentBodySchema>;

export const ManagerAssignmentDtoSchema = z.strictObject({
  id: peopleId,
  employeeId: peopleId,
  managerEmployeeId: peopleId,
  kind: ManagerAssignmentKindSchema,
  projectId: peopleId.nullable(),
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable(),
  endReason: z.string().nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  manager: EmployeeRefDtoSchema,
  projectName: z.string().nullable(),
});
export type ManagerAssignmentDto = z.infer<typeof ManagerAssignmentDtoSchema>;

export const LineManagerQuerySchema = z.strictObject({ on: peopleDate.optional() });

export const LineManagerDtoSchema = z.strictObject({
  userId: peopleId.nullable(),
  source: LineManagerSourceSchema,
  manager: EmployeeRefDtoSchema.nullable(),
  on: peopleDate,
});
export type LineManagerDto = z.infer<typeof LineManagerDtoSchema>;

export const StructureNodeDtoSchema = z.strictObject({
  employee: EmployeeRefDtoSchema,
  positionTitle: z.string().nullable(),
  departmentName: z.string().nullable(),
  isDepartmentHead: z.boolean(),
  managerEmployeeId: peopleId.nullable(),
});
export type StructureNodeDto = z.infer<typeof StructureNodeDtoSchema>;

export const StructureDtoSchema = z.strictObject({
  on: peopleDate,
  nodes: z.array(StructureNodeDtoSchema),
});
export type StructureDto = z.infer<typeof StructureDtoSchema>;

export const PeopleGapDtoSchema = z.strictObject({
  kind: PeopleGapKindSchema,
  employee: EmployeeRefDtoSchema.nullable(),
  detail: z.string(),
});
export type PeopleGapDto = z.infer<typeof PeopleGapDtoSchema>;

export const PeopleGapsDtoSchema = z.strictObject({ gaps: z.array(PeopleGapDtoSchema) });
export type PeopleGapsDto = z.infer<typeof PeopleGapsDtoSchema>;
