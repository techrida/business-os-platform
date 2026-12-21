// People lane (P7): performance review parts, goals and the review read (H25); H26 adds the moderation bodies.
import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';
import {
  EmployeeRefDtoSchema,
  PeopleExpectedVersionSchema,
  PeopleReasonSchema,
  PeopleQuantitySchema,
  peopleDateTime,
  peopleId,
} from './common.js';
import {
  PerformanceCycleStatusSchema,
  PerformancePartKindSchema,
  PerformanceReviewStatusSchema,
  PerformanceTemplateSpecSchema,
} from './performance.js';

export const PERFORMANCE_PART_STATUSES = ['draft', 'submitted'] as const;
export const PerformancePartStatusSchema = z.enum(PERFORMANCE_PART_STATUSES);
export type PerformancePartStatus = z.infer<typeof PerformancePartStatusSchema>;

export const PERFORMANCE_GOAL_STATUSES = ['proposed', 'agreed', 'dropped'] as const;
export const PerformanceGoalStatusSchema = z.enum(PERFORMANCE_GOAL_STATUSES);
export type PerformanceGoalStatus = z.infer<typeof PerformanceGoalStatusSchema>;

/** Keyed by question id. A rating question carries `rating` and `text: null`; a text question the reverse. */
export const ReviewAnswersSchema = z.record(
  z.string(),
  z.strictObject({ rating: z.number().nullable(), text: z.string().max(5000).nullable() }),
);
export type ReviewAnswers = z.infer<typeof ReviewAnswersSchema>;

export const ListPerformanceReviewsQuerySchema = z.strictObject({
  view: z.enum(['mine', 'team', 'all', 'feedback']).optional(),
  cycleId: peopleId.optional(),
  employeeId: peopleId.optional(),
  status: multi(PerformanceReviewStatusSchema),
  ...limitOffset({ max: 200, fallback: 50 }),
});
export type ListPerformanceReviewsQuery = z.infer<typeof ListPerformanceReviewsQuerySchema>;

export const PerformanceReviewPartDtoSchema = z.strictObject({
  id: peopleId,
  partKind: PerformancePartKindSchema,
  author: EmployeeRefDtoSchema,
  projectId: peopleId.nullable(),
  projectName: z.string().nullable(),
  answers: ReviewAnswersSchema.nullable(),
  status: PerformancePartStatusSchema,
  submittedAt: peopleDateTime.nullable(),
  version: z.number().int(),
});
export type PerformanceReviewPartDto = z.infer<typeof PerformanceReviewPartDtoSchema>;

export const PerformanceGoalInputSchema = z.strictObject({
  id: peopleId.optional(),
  title: z.string().trim().min(1).max(300),
  measure: z.string().trim().max(500).nullable().optional(),
  target: z.string().trim().max(500).nullable().optional(),
  weight: z.number().min(0).max(100).nullable().optional(),
  status: PerformanceGoalStatusSchema,
  selfScore: z.number().nullable().optional(),
  managerScore: z.number().nullable().optional(),
});
export type PerformanceGoalInput = z.infer<typeof PerformanceGoalInputSchema>;

export const PutReviewGoalsBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  goals: z.array(PerformanceGoalInputSchema).max(30),
});
export type PutReviewGoalsBody = z.infer<typeof PutReviewGoalsBodySchema>;

export const PerformanceGoalDtoSchema = z.strictObject({
  id: peopleId,
  reviewId: peopleId,
  title: z.string(),
  measure: z.string().nullable(),
  target: z.string().nullable(),
  weight: PeopleQuantitySchema.nullable(),
  status: PerformanceGoalStatusSchema,
  selfScore: PeopleQuantitySchema.nullable(),
  /** Absent for the employee (and a project manager) before the review is released. */
  managerScore: PeopleQuantitySchema.nullable().optional(),
  sortOrder: z.number().int(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
});
export type PerformanceGoalDto = z.infer<typeof PerformanceGoalDtoSchema>;

export const SaveReviewPartBodySchema = z.strictObject({
  /** Version of the part; absent on the first save of a self or manager part. */
  expectedVersion: PeopleExpectedVersionSchema.optional(),
  projectId: peopleId.nullable().optional(),
  answers: ReviewAnswersSchema,
  /** Manager part only. Absent keeps the stored rating; null clears it. */
  managerRating: z.number().nullable().optional(),
});
export type SaveReviewPartBody = z.infer<typeof SaveReviewPartBodySchema>;

export const SubmitReviewPartBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  projectId: peopleId.nullable().optional(),
});
export type SubmitReviewPartBody = z.infer<typeof SubmitReviewPartBodySchema>;

/** The invited person is `projects.project_manager_user_id` of that project. */
export const InviteProjectManagerBodySchema = z.strictObject({ projectId: peopleId });
export type InviteProjectManagerBody = z.infer<typeof InviteProjectManagerBodySchema>;

/** A project the review manager may ask for feedback (route `GET /v1/performance/reviews/:id/projects`). */
export const ReviewProjectOptionDtoSchema = z.strictObject({
  projectId: peopleId,
  projectCode: z.string(),
  projectName: z.string(),
  projectManager: EmployeeRefDtoSchema,
  invited: z.boolean(),
});
export type ReviewProjectOptionDto = z.infer<typeof ReviewProjectOptionDtoSchema>;

export const PerformanceReviewDtoSchema = z.strictObject({
  id: peopleId,
  cycleId: peopleId,
  cycleName: z.string(),
  cycleStatus: PerformanceCycleStatusSchema,
  employee: EmployeeRefDtoSchema,
  manager: EmployeeRefDtoSchema.nullable(),
  status: PerformanceReviewStatusSchema,
  spec: PerformanceTemplateSpecSchema,
  parts: z.array(PerformanceReviewPartDtoSchema),
  goals: z.array(PerformanceGoalDtoSchema),
  attachmentDocumentIds: z.array(peopleId),
  releasedAt: peopleDateTime.nullable(),
  acknowledgedAt: peopleDateTime.nullable(),
  acknowledgementComment: z.string().nullable(),
  employeeDisagrees: z.boolean(),
  finalisedAt: peopleDateTime.nullable(),
  contentSha256: z.string().nullable(),
  version: z.number().int(),
  /** Absent for the employee before `released`, and for a project manager. */
  managerRating: PeopleQuantitySchema.nullable().optional(),
  finalRating: PeopleQuantitySchema.nullable().optional(),
  /** Present only for a caller holding `performance.manage`. */
  moderationNote: z.string().nullable().optional(),
});
export type PerformanceReviewDto = z.infer<typeof PerformanceReviewDtoSchema>;

// H26: moderation, release, acknowledgement, finalise and addendum bodies.
export const ModerateReviewBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  /** Absent or null keeps the manager's rating as the final rating. */
  finalRating: z.number().nullable().optional(),
  moderationNote: z.string().trim().max(5000).nullable().optional(),
});
export type ModerateReviewBody = z.infer<typeof ModerateReviewBodySchema>;

export const AcknowledgeReviewBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  comment: z.string().trim().max(5000).nullable().optional(),
  disagrees: z.boolean(),
});
export type AcknowledgeReviewBody = z.infer<typeof AcknowledgeReviewBodySchema>;

export const FinaliseReviewBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  /** Required when the review was not acknowledged (409 finalise_reason_required). */
  reason: PeopleReasonSchema.optional(),
});
export type FinaliseReviewBody = z.infer<typeof FinaliseReviewBodySchema>;

export const AddReviewAddendumBodySchema = z.strictObject({
  answers: ReviewAnswersSchema,
  note: PeopleReasonSchema,
});
export type AddReviewAddendumBody = z.infer<typeof AddReviewAddendumBodySchema>;

/** Key under which an addendum part stores its note inside `answers` (a question id cannot start with `_`). */
export const ADDENDUM_NOTE_KEY = '_note';
