// Retention of private People data (P7 unit H05; plan names/people/api.md section 13).
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { peopleDate, peopleDateTime, peopleId } from './common.js';

export const RETENTION_DATA_CLASSES = [
  'checkin_photo',
  'checkin_location',
  'raw_punches',
  'leave_evidence',
  'employee_file',
  'performance_reviews',
] as const;
export const RetentionDataClassSchema = z.enum(RETENTION_DATA_CLASSES);
export type RetentionDataClass = z.infer<typeof RetentionDataClassSchema>;

export const RETENTION_RUN_OUTCOMES = ['not_set', 'nothing_due', 'purged'] as const;
export const RetentionRunOutcomeSchema = z.enum(RETENTION_RUN_OUTCOMES);
export type RetentionRunOutcome = z.infer<typeof RetentionRunOutcomeSchema>;

/** The settings key that holds a class's period in months (null = "Retention not set"). */
export function retentionSettingKey<C extends RetentionDataClass>(
  dataClass: C,
): `people.retention.${C}` {
  return `people.retention.${dataClass}`;
}

export const ListRetentionRunsQuerySchema = z.strictObject({ ...limitOffset() });
export type ListRetentionRunsQuery = z.infer<typeof ListRetentionRunsQuerySchema>;

export const RetentionRunDtoSchema = z.strictObject({
  id: peopleId,
  runDate: peopleDate,
  dataClass: RetentionDataClassSchema,
  retentionMonths: z.number().int().nullable(),
  cutOff: peopleDate.nullable(),
  outcome: RetentionRunOutcomeSchema,
  purgedCount: z.number().int(),
  detail: z.record(z.string(), z.number().int()),
  createdAt: peopleDateTime,
});
export type RetentionRunDto = z.infer<typeof RetentionRunDtoSchema>;

export const RetentionStatusDtoSchema = z.strictObject({
  classes: z.array(
    z.strictObject({
      dataClass: RetentionDataClassSchema,
      months: z.number().int().nullable(),
      /** The saved settings version, or null while the built-in default (empty) applies. Sent back as expectedVersion. */
      version: z.number().int().nullable(),
      lastRun: RetentionRunDtoSchema.nullable(),
    }),
  ),
});
export type RetentionStatusDto = z.infer<typeof RetentionStatusDtoSchema>;
