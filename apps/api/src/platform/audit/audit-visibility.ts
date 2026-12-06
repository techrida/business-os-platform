// The one function every audit read path returns through (5e condition on X-S01): first People's deny filter
// (H01), then the cost-figure filter (D29). Neither filter is replaced or changed here.
import type { AuditEventDto } from '@bos/contracts';

import type { Principal } from '../authz/principal';
import { eventsVisibleTo } from './cost-redaction';
import {
  type ApprovalDocumentTypes,
  NO_APPROVAL_DOCUMENT_TYPES,
  peopleEventsVisibleTo,
} from './people-redaction';

export function visibleAuditEvents(
  principal: Principal | undefined,
  events: readonly AuditEventDto[],
  approvalTypes: ApprovalDocumentTypes = NO_APPROVAL_DOCUMENT_TYPES,
): AuditEventDto[] {
  const people = peopleEventsVisibleTo(principal, events, approvalTypes);
  return eventsVisibleTo(principal, people);
}
