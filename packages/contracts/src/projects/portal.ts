// What the customer portal shows of a project (US-217 to US-219, D-P5-13). Every DTO here is a strict ALLOWLIST:
// a field not named is never sent, and the strict schemas refuse an object that carries one, so internal tasks, cost,
// margin, internal comments and other customers' data cannot leak by a spread in the API. `customer_admin` manages
// their own company's portal users; `customer_user` reads, comments, uploads and submits change requests.
import { z } from 'zod';

import { EmailSchema } from '../emails.js';
import { CurrencySchema, DecimalString } from '../money.js';
import { P5ExpectedVersionSchema, p5Date, p5DateTime, p5Id } from './common.js';
import { MilestoneStatusSchema } from './milestones.js';
import type { ProjectStatus } from './projects.js';
import { UatObservationInputSchema, UatSessionStatusSchema, UatSeveritySchema } from './uat.js';

/** The high-level status a customer sees (US-218). Draft and cancelled projects are not shown at all. */
export const PORTAL_PROJECT_STATUSES = ['planned', 'in_progress', 'on_hold', 'completed'] as const;
export const PortalProjectStatusSchema = z.enum(PORTAL_PROJECT_STATUSES);
export type PortalProjectStatus = z.infer<typeof PortalProjectStatusSchema>;

/**
 * What the customer sees for each staff status, or null where the project is kept out of the portal. The Record type
 * makes the mapping exhaustive: a new staff status fails to compile until it is mapped here.
 * - Awaiting Customer and UAT show as in progress: to the customer the work is still under way.
 * - Draft is internal planning and is not shown.
 * - Cancelled is not shown: the portal status list cannot express it and the portal DTO stays unchanged, so a
 *   cancelled project drops out of the customer's list rather than appearing under a misleading status.
 */
export const PORTAL_STATUS_BY_PROJECT_STATUS: Readonly<
  Record<ProjectStatus, PortalProjectStatus | null>
> = {
  draft: null,
  planned: 'planned',
  active: 'in_progress',
  on_hold: 'on_hold',
  awaiting_customer: 'in_progress',
  uat: 'in_progress',
  completed: 'completed',
  cancelled: null,
};

/**
 * The portal status of a project, or null when the project must not be listed in the portal at all (Draft, Cancelled).
 * Callers drop a project whose status maps to null.
 */
export function portalProjectStatusOf(status: ProjectStatus): PortalProjectStatus | null {
  return PORTAL_STATUS_BY_PROJECT_STATUS[status];
}

export const PortalProjectSummarySchema = z.strictObject({
  id: p5Id,
  code: z.string().min(1),
  name: z.string().min(1),
  status: PortalProjectStatusSchema,
  plannedStart: p5Date.nullable(),
  plannedEnd: p5Date.nullable(),
  /** Share of customer-visible milestones accepted, 0 to 100. */
  progressPct: z.number().int().min(0).max(100),
  projectManagerName: z.string().min(1),
});
export type PortalProjectSummary = z.infer<typeof PortalProjectSummarySchema>;

/** A milestone the staff chose to show (`customerVisible`), without its internal fields. */
export const PortalProjectMilestoneSchema = z.strictObject({
  id: p5Id,
  title: z.string().min(1),
  dueDate: p5Date.nullable(),
  status: MilestoneStatusSchema,
  requiresCustomerSignOff: z.boolean(),
  deliverables: z.array(
    z.strictObject({
      id: p5Id,
      title: z.string().min(1),
      status: z.enum(['pending', 'delivered', 'accepted', 'rejected']),
    }),
  ),
});
export type PortalProjectMilestone = z.infer<typeof PortalProjectMilestoneSchema>;

export const PortalMilestoneSignOffBodySchema = z.strictObject({ signoffDocumentId: p5Id });
export type PortalMilestoneSignOffBody = z.infer<typeof PortalMilestoneSignOffBodySchema>;

/** A comment on the project thread the customer shares with staff (project_portal_comments). Internal notes never. */
export const PortalProjectCommentSchema = z.strictObject({
  id: p5Id,
  authorName: z.string().min(1),
  authorKind: z.enum(['customer', 'staff']),
  body: z.string().min(1),
  createdAt: p5DateTime,
});
export type PortalProjectComment = z.infer<typeof PortalProjectCommentSchema>;

export const CreatePortalProjectCommentBodySchema = z.strictObject({
  body: z.string().trim().min(1).max(10000),
});

/** What the project shares with the customer, either way (project_shared_documents, US-219). */
export const PORTAL_SHARED_DOCUMENT_KINDS = [
  'purchase_order',
  'acceptance_evidence',
  'change_request_file',
  'uat_feedback',
  'deliverable',
  'other',
] as const;
export const PortalSharedDocumentKindSchema = z.enum(PORTAL_SHARED_DOCUMENT_KINDS);

export const PortalSharedDocumentSchema = z.strictObject({
  id: p5Id,
  documentId: p5Id,
  kind: PortalSharedDocumentKindSchema,
  fileName: z.string().min(1),
  sharedBy: z.enum(['customer', 'staff']),
  createdAt: p5DateTime,
});
export type PortalSharedDocument = z.infer<typeof PortalSharedDocumentSchema>;

/** Attach an uploaded file to the project for staff (US-219): notifies the internal owner. */
export const SharePortalDocumentBodySchema = z.strictObject({
  documentId: p5Id,
  kind: PortalSharedDocumentKindSchema,
  changeRequestId: p5Id.nullable().optional(),
  uatSessionId: p5Id.nullable().optional(),
});

/**
 * A change request as the customer sees it: the price they would pay (or save) and the impact on dates, but never
 * the internal cost impact, the margin impact, the effort hours or the internal assessment.
 */
export const PortalChangeRequestSchema = z.strictObject({
  version: z.number().int().min(1),
  id: p5Id,
  number: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  status: z.enum([
    'submitted',
    'under_review',
    'awaiting_your_approval',
    'approved',
    'rejected',
    'withdrawn',
  ]),
  priced: z.boolean(),
  currency: CurrencySchema.nullable(),
  /** Signed: negative for a descope. */
  amount: DecimalString.nullable(),
  timelineImpactDays: z.number().int().nullable(),
  requiresSignedAddendum: z.boolean(),
  createdAt: p5DateTime,
});
export type PortalChangeRequest = z.infer<typeof PortalChangeRequestSchema>;

/** The keys a portal change request may carry, for an API-side allowlist pick. */
export const PORTAL_CHANGE_REQUEST_KEYS = Object.keys(
  PortalChangeRequestSchema.shape,
) as readonly (keyof PortalChangeRequest)[];

export const SubmitPortalChangeRequestBodySchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(20000),
  reason: z.string().trim().min(1).max(5000),
  documentIds: z.array(p5Id).max(20).default([]),
});

/** The customer admin's decision on a priced change request (`portal.change_request.approve`). */
export const DecidePortalChangeRequestBodySchema = z
  .strictObject({
    expectedVersion: P5ExpectedVersionSchema,
    decision: z.enum(['approve', 'reject']),
    comment: z.string().max(5000).optional(),
    signedAddendumDocumentId: p5Id.nullable().optional(),
  })
  .refine((b) => b.decision === 'approve' || (b.comment ?? '').trim().length > 0, {
    path: ['comment'],
    message: 'Say why you reject the change',
  });

/** A UAT package as the customer reviews it (US-215), with only the fields the customer needs. */
export const PortalUatSessionSchema = z.strictObject({
  version: z.number().int().min(1),
  id: p5Id,
  title: z.string().min(1),
  status: UatSessionStatusSchema,
  milestoneTitle: z.string().nullable(),
  testCases: z.array(
    z.strictObject({
      id: p5Id,
      title: z.string().min(1),
      steps: z.string().nullable(),
      expectedResult: z.string().nullable(),
    }),
  ),
  observations: z.array(
    z.strictObject({
      id: p5Id,
      severity: UatSeveritySchema,
      description: z.string(),
      status: z.enum(['open', 'fixed', 'waived', 'closed']),
    }),
  ),
  /** The files the project team sent with the package. `scanned` is false when no virus scanner checked the file. */
  documents: z.array(
    z.strictObject({
      documentId: p5Id,
      fileName: z.string().min(1),
      scanned: z.boolean(),
    }),
  ),
  sentAt: p5DateTime.nullable(),
});
export type PortalUatSession = z.infer<typeof PortalUatSessionSchema>;

export const PortalUatSignOffBodySchema = z
  .strictObject({
    expectedVersion: P5ExpectedVersionSchema,
    decision: z.enum(['accept', 'accept_with_observations', 'reject']),
    comment: z.string().max(5000).optional(),
    observations: z.array(UatObservationInputSchema).max(200).default([]),
    signedDocumentId: p5Id.nullable().optional(),
  })
  .refine((b) => b.decision !== 'accept' || !b.observations.length, {
    path: ['observations'],
    message: 'Accept carries no new observations',
  })
  .refine((b) => b.decision !== 'reject' || !!b.comment?.trim() || b.observations.length > 0, {
    path: ['comment'],
    message: 'Explain the rejection or add an observation',
  });

// --- Portal user management by the customer admin (US-217, D-P5-13) ---

/** The portal roles a customer admin may give within their own company. Never a staff or vendor role. */
export const CUSTOMER_PORTAL_ROLE_KEYS = ['customer_user', 'customer_admin'] as const;
export const CustomerPortalRoleKeySchema = z.enum(CUSTOMER_PORTAL_ROLE_KEYS);
export type CustomerPortalRoleKey = z.infer<typeof CustomerPortalRoleKeySchema>;

export const PORTAL_USER_STATUSES = ['invited', 'active', 'disabled'] as const;
export const PortalUserStatusSchema = z.enum(PORTAL_USER_STATUSES);

export const PortalCompanyUserSchema = z.strictObject({
  id: p5Id,
  displayName: z.string().min(1),
  email: z.email(),
  role: CustomerPortalRoleKeySchema,
  status: PortalUserStatusSchema,
  invitedAt: p5DateTime.nullable(),
  lastLoginAt: p5DateTime.nullable(),
});
export type PortalCompanyUser = z.infer<typeof PortalCompanyUserSchema>;

/** Invite a colleague of the same company. The company is the caller's, never a body field. */
export const InvitePortalCompanyUserBodySchema = z.strictObject({
  givenName: z.string().trim().min(1).max(100),
  familyName: z.string().trim().min(1).max(100),
  email: EmailSchema,
  role: CustomerPortalRoleKeySchema,
});
export type InvitePortalCompanyUserBody = z.infer<typeof InvitePortalCompanyUserBodySchema>;

export const UpdatePortalCompanyUserBodySchema = z
  .strictObject({
    role: CustomerPortalRoleKeySchema.optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .refine((b) => b.role !== undefined || b.status !== undefined, 'Change the role or the status');
