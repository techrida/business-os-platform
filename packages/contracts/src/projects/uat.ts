// User acceptance testing (US-215, D-P5-12): the UAT package staff prepare, its test cases, the customer's
// observations with their severity, and the customer's decision. An open critical observation blocks closure and
// billing until it is fixed or waived; a waiver is approved by Management, and by the Founder too above NPR 1,000,000
// equivalent (the `uat_waiver` workflow). An approved waiver unblocks both.
import { z } from 'zod';

import { DecimalString } from '../money.js';
import { P5ExpectedVersionSchema, P5ReasonSchema, p5DateTime, p5Id } from './common.js';

export const UAT_SESSION_STATUSES = [
  'draft',
  'sent_to_customer',
  'accepted',
  'accepted_with_observations',
  'rejected',
] as const;
export const UatSessionStatusSchema = z.enum(UAT_SESSION_STATUSES);
export type UatSessionStatus = z.infer<typeof UatSessionStatusSchema>;

export const UAT_SEVERITIES = ['critical', 'major', 'minor', 'cosmetic'] as const;
export const UatSeveritySchema = z.enum(UAT_SEVERITIES);
export type UatSeverity = z.infer<typeof UatSeveritySchema>;

export const UAT_OBSERVATION_STATUSES = ['open', 'fixed', 'waived', 'closed'] as const;
export const UatObservationStatusSchema = z.enum(UAT_OBSERVATION_STATUSES);
export type UatObservationStatus = z.infer<typeof UatObservationStatusSchema>;

export const UAT_TEST_CASE_RESULTS = ['not_run', 'passed', 'failed'] as const;
export const UatTestCaseResultSchema = z.enum(UAT_TEST_CASE_RESULTS);

export const UatTestCaseInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(300),
  steps: z.string().max(10000).optional(),
  expectedResult: z.string().max(5000).optional(),
});

export const CreateUatSessionBodySchema = z.strictObject({
  projectId: p5Id,
  milestoneId: p5Id.nullable().optional(),
  title: z.string().trim().min(1).max(200),
  testCases: z.array(UatTestCaseInputSchema).min(1).max(500),
  documentIds: z.array(p5Id).default([]),
});
export type CreateUatSessionBody = z.infer<typeof CreateUatSessionBodySchema>;

export const SendUatSessionBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});

export const UatObservationInputSchema = z.strictObject({
  testCaseId: p5Id.nullable().optional(),
  severity: UatSeveritySchema,
  description: z.string().trim().min(1).max(10000),
  documentIds: z.array(p5Id).max(20).default([]),
});
export type UatObservationInput = z.infer<typeof UatObservationInputSchema>;

export const UatObservationDtoSchema = z.strictObject({
  id: p5Id,
  testCaseId: p5Id.nullable(),
  severity: UatSeveritySchema,
  status: UatObservationStatusSchema,
  description: z.string(),
  waiverApprovalRequestId: p5Id.nullable(),
  documentIds: z.array(p5Id),
  createdAt: p5DateTime,
});
export type UatObservationDto = z.infer<typeof UatObservationDtoSchema>;

/**
 * Whether any critical observation still blocks closure and billing: one that is open, or marked waived without
 * naming the approval of its waiver. The database lets an observation be waived only by an approved waiver of its
 * session that lists it (uat_observations_waiver), so a waived row read from it always names one.
 */
export function hasBlockingObservation(
  observations: readonly Pick<
    UatObservationDto,
    'severity' | 'status' | 'waiverApprovalRequestId'
  >[],
): boolean {
  return observations.some(
    (o) =>
      o.severity === 'critical' &&
      (o.status === 'open' || (o.status === 'waived' && o.waiverApprovalRequestId === null)),
  );
}

/**
 * The customer's sign-off (US-215): accept, accept with observations, or reject. Rejecting or accepting with
 * observations needs at least one observation; a plain accept carries none.
 */
export const UatSignOffBodySchema = z
  .strictObject({
    expectedVersion: P5ExpectedVersionSchema,
    decision: z.enum(['accept', 'accept_with_observations', 'reject']),
    comment: z.string().max(5000).optional(),
    observations: z.array(UatObservationInputSchema).max(200).default([]),
    /** The signed acceptance document, when the customer uploads one. */
    signedDocumentId: p5Id.nullable().optional(),
  })
  .refine((b) => (b.decision === 'accept') === (b.observations.length === 0), {
    path: ['observations'],
    message:
      'Accept carries no observations; accept with observations or reject needs at least one',
  });
export type UatSignOffBody = z.infer<typeof UatSignOffBodySchema>;

/**
 * Ask to waive open critical observations (D-P5-12). The waiver records exactly these observations
 * (uat_waiver_observations, frozen once its approval is requested), and only they can be waived by it.
 */
export const RequestUatWaiverBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  observationIds: z
    .array(p5Id)
    .min(1)
    .max(100)
    .refine(
      (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
      'List each observation once',
    ),
  reason: P5ReasonSchema,
});
export type RequestUatWaiverBody = z.infer<typeof RequestUatWaiverBodySchema>;

/**
 * The `uat_waiver` workflow's facts. `amountNpr` is the NPR equivalent of the billing the waiver unblocks (the
 * milestone's schedule line, or the remaining contract value when no milestone is linked); never negative.
 */
export const UatWaiverApprovalFactsSchema = z.strictObject({
  amountNpr: DecimalString.refine((v) => !v.startsWith('-'), 'Pass a non-negative amount'),
  requesterIsFounder: z.boolean(),
  projectId: p5Id,
  uatSessionId: p5Id,
  criticalCount: z.number().int().min(1),
});
export type UatWaiverApprovalFacts = z.infer<typeof UatWaiverApprovalFactsSchema>;

export const UatSessionDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  milestoneId: p5Id.nullable(),
  title: z.string().min(1),
  status: UatSessionStatusSchema,
  testCases: z.array(
    z.strictObject({
      id: p5Id,
      title: z.string().min(1),
      steps: z.string().nullable(),
      expectedResult: z.string().nullable(),
      result: UatTestCaseResultSchema,
    }),
  ),
  observations: z.array(UatObservationDtoSchema),
  sentAt: p5DateTime.nullable(),
  signedOffAt: p5DateTime.nullable(),
  signedOffByUserId: p5Id.nullable(),
  documentIds: z.array(p5Id),
  version: z.number().int().min(1),
});
export type UatSessionDto = z.infer<typeof UatSessionDtoSchema>;
