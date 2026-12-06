// Performance templates, cycles and the review list item (P7 unit H24; plan names/people/api.md section 12c).
import { z } from 'zod';

import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

export const PERFORMANCE_TEMPLATE_STATUSES = ['active', 'retired'] as const;
export const PerformanceTemplateStatusSchema = z.enum(PERFORMANCE_TEMPLATE_STATUSES);
export type PerformanceTemplateStatus = z.infer<typeof PerformanceTemplateStatusSchema>;
export const PERFORMANCE_TEMPLATE_VERSION_STATUSES = ['draft', 'published'] as const;
export const PerformanceTemplateVersionStatusSchema = z.enum(PERFORMANCE_TEMPLATE_VERSION_STATUSES);
export type PerformanceTemplateVersionStatus = z.infer<
  typeof PerformanceTemplateVersionStatusSchema
>;
export const PERFORMANCE_CYCLE_STATUSES = [
  'draft',
  'self_review',
  'manager_review',
  'moderation',
  'released',
  'closed',
  'discarded',
] as const;
export const PerformanceCycleStatusSchema = z.enum(PERFORMANCE_CYCLE_STATUSES);
export type PerformanceCycleStatus = z.infer<typeof PerformanceCycleStatusSchema>;
export const PERFORMANCE_REVIEW_STATUSES = [
  'not_started',
  'self_submitted',
  'manager_submitted',
  'moderated',
  'released',
  'acknowledged',
  'finalised',
] as const;
export const PerformanceReviewStatusSchema = z.enum(PERFORMANCE_REVIEW_STATUSES);
export type PerformanceReviewStatus = z.infer<typeof PerformanceReviewStatusSchema>;
export const PERFORMANCE_PART_KINDS = ['self', 'manager', 'pm_feedback', 'addendum'] as const;
export const PerformancePartKindSchema = z.enum(PERFORMANCE_PART_KINDS);
export type PerformancePartKind = z.infer<typeof PerformancePartKindSchema>;
export const PERFORMANCE_QUESTION_KINDS = ['rating', 'text'] as const;
export const PerformanceQuestionKindSchema = z.enum(PERFORMANCE_QUESTION_KINDS);
export type PerformanceQuestionKind = z.infer<typeof PerformanceQuestionKindSchema>;

const specId = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

export const PerformanceQuestionSchema = z.strictObject({
  id: specId,
  label: z.string().trim().min(1).max(300),
  kind: PerformanceQuestionKindSchema,
  required: z.boolean(),
  weight: z.number().min(0).max(100).nullable(),
});
export type PerformanceQuestion = z.infer<typeof PerformanceQuestionSchema>;

export const PerformanceSectionSchema = z.strictObject({
  id: specId,
  title: z.string().trim().min(1).max(160),
  answeredBy: z.array(z.enum(['self', 'manager', 'pm_feedback'])).min(1),
  questions: z.array(PerformanceQuestionSchema).min(1).max(50),
});
export type PerformanceSection = z.infer<typeof PerformanceSectionSchema>;

export const PerformanceTemplateSpecSchema = z.strictObject({
  ratingScale: z.strictObject({
    min: z.number().int(),
    max: z.number().int(),
    labels: z.array(
      z.strictObject({ value: z.number().int(), label: z.string().trim().min(1).max(60) }),
    ),
  }),
  sections: z.array(PerformanceSectionSchema).min(1).max(20),
  goalsEnabled: z.boolean(),
});
export type PerformanceTemplateSpec = z.infer<typeof PerformanceTemplateSpecSchema>;

export const CreatePerformanceTemplateBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  spec: PerformanceTemplateSpecSchema,
});
export type CreatePerformanceTemplateBody = z.infer<typeof CreatePerformanceTemplateBodySchema>;

export const SavePerformanceTemplateVersionBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  spec: PerformanceTemplateSpecSchema,
});
export type SavePerformanceTemplateVersionBody = z.infer<
  typeof SavePerformanceTemplateVersionBodySchema
>;

export const PerformanceTemplateVersionDtoSchema = z.strictObject({
  id: peopleId,
  templateId: peopleId,
  versionNo: z.number().int(),
  spec: PerformanceTemplateSpecSchema,
  status: PerformanceTemplateVersionStatusSchema,
  publishedBy: peopleId.nullable(),
  publishedAt: peopleDateTime.nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
});
export type PerformanceTemplateVersionDto = z.infer<typeof PerformanceTemplateVersionDtoSchema>;

export const PerformanceTemplateDtoSchema = z.strictObject({
  id: peopleId,
  name: z.string(),
  status: PerformanceTemplateStatusSchema,
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  versions: z.array(PerformanceTemplateVersionDtoSchema),
});
export type PerformanceTemplateDto = z.infer<typeof PerformanceTemplateDtoSchema>;

export const CreatePerformanceCycleBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  periodStart: peopleDate,
  periodEnd: peopleDate,
  templateVersionId: peopleId,
  selfDue: peopleDate.nullable().optional(),
  managerDue: peopleDate.nullable().optional(),
  releaseOn: peopleDate.nullable().optional(),
});
export type CreatePerformanceCycleBody = z.infer<typeof CreatePerformanceCycleBodySchema>;

export const UpdatePerformanceCycleBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  cycle: CreatePerformanceCycleBodySchema.partial(),
});
export type UpdatePerformanceCycleBody = z.infer<typeof UpdatePerformanceCycleBodySchema>;

export const PutCycleParticipantsBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  employeeIds: z.array(peopleId).max(2000),
});
export type PutCycleParticipantsBody = z.infer<typeof PutCycleParticipantsBodySchema>;

export const PerformanceReviewListItemDtoSchema = z.strictObject({
  id: peopleId,
  cycleId: peopleId,
  cycleName: z.string(),
  employee: EmployeeRefDtoSchema,
  manager: EmployeeRefDtoSchema.nullable(),
  status: PerformanceReviewStatusSchema,
  dueOn: peopleDate.nullable(),
  myTurn: z.boolean(),
});
export type PerformanceReviewListItemDto = z.infer<typeof PerformanceReviewListItemDtoSchema>;

export const PerformanceCycleDtoSchema = z.strictObject({
  id: peopleId,
  name: z.string(),
  periodStart: peopleDate,
  periodEnd: peopleDate,
  templateVersionId: peopleId,
  status: PerformanceCycleStatusSchema,
  selfDue: peopleDate.nullable(),
  managerDue: peopleDate.nullable(),
  releaseOn: peopleDate.nullable(),
  openedAt: peopleDateTime.nullable(),
  closedAt: peopleDateTime.nullable(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  templateName: z.string(),
  participants: z.number().int(),
  progress: z.record(PerformanceReviewStatusSchema, z.number().int()),
});
export type PerformanceCycleDto = z.infer<typeof PerformanceCycleDtoSchema>;

export const PerformanceCycleDetailDtoSchema = PerformanceCycleDtoSchema.extend({
  participantList: z.array(EmployeeRefDtoSchema),
  reviews: z.array(PerformanceReviewListItemDtoSchema),
});
export type PerformanceCycleDetailDto = z.infer<typeof PerformanceCycleDetailDtoSchema>;
