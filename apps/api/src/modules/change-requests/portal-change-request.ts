import {
  PORTAL_CHANGE_REQUEST_KEYS,
  PortalChangeRequestSchema,
  type ChangeRequestDto,
  type PortalChangeRequest,
} from '@bos/contracts';

const portalStatus = {
  submitted: 'submitted',
  assessing: 'under_review',
  pending_internal_approval: 'under_review',
  pending_customer_approval: 'awaiting_your_approval',
  approved: 'approved',
  applied: 'approved',
  rejected: 'rejected',
  withdrawn: 'withdrawn',
} satisfies Record<ChangeRequestDto['status'], PortalChangeRequest['status']>;

export function portalChangeRequest(request: ChangeRequestDto): PortalChangeRequest {
  const fields = {
    ...request,
    status: portalStatus[request.status],
    priced: request.pricing === 'priced',
  };
  return PortalChangeRequestSchema.parse(
    Object.fromEntries(PORTAL_CHANGE_REQUEST_KEYS.map((key) => [key, fields[key]])),
  );
}
