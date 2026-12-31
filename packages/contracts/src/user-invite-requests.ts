// User invite requests with permission-escalation approval: an invite whose requested roles exceed what the caller
// holds waits in app.user_invite_requests until an eligible approver (an active founder, or a staff user holding
// admin.users.invite + admin.roles.write and a superset of the requested grants) approves or rejects it.
import { z } from 'zod';

import { AccessLevelSchema } from './access-model.js';
import { RoleKeySchema } from './authz.js';
import { emailInput } from './emails.js';

export const INVITE_REQUEST_STATUSES = [
  'pending_approval',
  'approved_sending',
  'sent',
  'rejected',
  'cancelled',
] as const;
export const InviteRequestStatusSchema = z.enum(INVITE_REQUEST_STATUSES);
export type InviteRequestStatus = z.infer<typeof InviteRequestStatusSchema>;

export const CreateInviteRequestBodySchema = z.object({
  email: emailInput(320),
  givenName: z.string().trim().min(1).max(200),
  familyName: z.string().trim().min(1).max(200),
  roles: z.array(RoleKeySchema).max(20),
  departmentId: z.guid().optional(),
  level: AccessLevelSchema.optional(),
  /** When set, approval links the sent login to this employee record. */
  employeeId: z.guid().optional(),
});
export type CreateInviteRequestBody = z.infer<typeof CreateInviteRequestBodySchema>;

export const InviteRequestListQuerySchema = z.object({
  employeeId: z.guid().optional(),
  status: InviteRequestStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type InviteRequestListQuery = z.infer<typeof InviteRequestListQuerySchema>;

export const InviteRequestDtoSchema = z.object({
  id: z.guid(),
  employeeId: z.guid().nullable(),
  email: z.string(),
  givenName: z.string(),
  familyName: z.string(),
  roles: z.array(RoleKeySchema),
  departmentId: z.guid().nullable(),
  level: AccessLevelSchema,
  status: InviteRequestStatusSchema,
  requestedBy: z.guid(),
  decidedBy: z.guid().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  rejectionReason: z.string().nullable(),
  resultingUserId: z.guid().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  canApprove: z.boolean(),
  canCancel: z.boolean(),
});
export type InviteRequestDto = z.infer<typeof InviteRequestDtoSchema>;

export const InviteRequestListSchema = z.object({ items: z.array(InviteRequestDtoSchema) });
export type InviteRequestList = z.infer<typeof InviteRequestListSchema>;

export const InviteRequestRejectBodySchema = z.object({
  reason: z.string().trim().max(1000).nullable().optional(),
  rejectionReason: z.string().trim().max(1000).nullable().optional(),
});
export type InviteRequestRejectBody = z.infer<typeof InviteRequestRejectBodySchema>;

export const InvitedUserSummarySchema = z.object({
  userId: z.guid(),
  zitadelUserId: z.string(),
  created: z.boolean(),
});
export type InvitedUserSummary = z.infer<typeof InvitedUserSummarySchema>;

/** POST /v1/admin/users/invite-requests: immediate sent invite, or a queued pending approval. */
export const InviteRequestSubmitResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('sent'),
    user: InvitedUserSummarySchema,
    request: InviteRequestDtoSchema.optional(),
  }),
  z.object({ status: z.literal('pending_approval'), request: InviteRequestDtoSchema }),
]);
export type InviteRequestSubmitResponse = z.infer<typeof InviteRequestSubmitResponseSchema>;

/** The response of approve, reject and cancel: the request in its new state. */
export const InviteRequestDecisionResponseSchema = z.object({
  status: z.enum(['sent', 'rejected', 'cancelled']).optional(),
  user: InvitedUserSummarySchema.optional(),
  request: InviteRequestDtoSchema,
});
export type InviteRequestDecisionResponse = z.infer<typeof InviteRequestDecisionResponseSchema>;
