// The caller's own employee record and the "My work" tiles (P7 unit H02; H10 adds the team block, H03 the line manager).
import { z } from 'zod';

import { EmployeeRefDtoSchema, peopleId } from './common.js';
import { EmployeeBankAccountDtoSchema, EmployeeDtoSchema } from './employees.js';
import { LineManagerDtoSchema } from './structure.js';

export const MY_WORK_TILE_KEYS = [
  'profile',
  'tasks',
  'timesheets',
  'attendance',
  'leave',
  'expenses',
  'documents',
  'performance',
  'payslips',
] as const;
export const MyWorkTileKeySchema = z.enum(MY_WORK_TILE_KEYS);
export type MyWorkTileKey = z.infer<typeof MyWorkTileKeySchema>;

export const MyEmployeeDtoSchema = z.strictObject({
  employee: EmployeeDtoSchema.nullable(),
  bankAccounts: z.array(EmployeeBankAccountDtoSchema),
  lineManager: LineManagerDtoSchema.nullable(),
  directReportCount: z.number().int().min(0),
});
export type MyEmployeeDto = z.infer<typeof MyEmployeeDtoSchema>;

export const MyWorkTileDtoSchema = z.strictObject({
  key: MyWorkTileKeySchema,
  title: z.string(),
  headline: z.string().nullable(),
  lines: z.array(z.string()).max(3),
  links: z.array(z.strictObject({ label: z.string(), href: z.string() })),
});
export type MyWorkTileDto = z.infer<typeof MyWorkTileDtoSchema>;

export const MyTeamDtoSchema = z.strictObject({
  awayToday: z.array(z.strictObject({ employee: EmployeeRefDtoSchema, label: z.string() })),
  approvalsWaiting: z.number().int().min(0),
});
export type MyTeamDto = z.infer<typeof MyTeamDtoSchema>;

export const WorkSummaryDtoSchema = z.strictObject({
  employeeId: peopleId.nullable(),
  tiles: z.array(MyWorkTileDtoSchema),
  team: MyTeamDtoSchema.nullable(),
});
export type WorkSummaryDto = z.infer<typeof WorkSummaryDtoSchema>;
