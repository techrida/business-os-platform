import 'server-only';

import type { ApprovalRequestDto } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { getApprovalRequest, getInbox } from '@/lib/api-kernel';
import type { Session } from '@/lib/session';

export interface RecordApproval {
  approval: ApprovalRequestDto | 'failed' | null;
  canDecide: boolean;
}

/**
 * The approval request of a record and whether it is the reader's turn. A missing request (404) reads as never
 * submitted; any other failure, a refusal (403) included, gives `'failed'`. The reader may decide only a pending request
 * their Inbox lists, the rule of the Inbox detail page; an Inbox that fails or is refused gives false.
 * `requestId` null means the record has no approval request.
 */
export async function loadRecordApproval(
  session: Session,
  requestId: string | null,
): Promise<RecordApproval> {
  if (requestId === null) return { approval: null, canDecide: false };
  const [detail, inbox] = await Promise.allSettled([
    getApprovalRequest(session, requestId),
    getInbox(session),
  ]);
  if (detail.status === 'rejected') {
    return detail.reason instanceof ApiError && detail.reason.status === 404
      ? { approval: null, canDecide: false }
      : { approval: 'failed', canDecide: false };
  }
  const approval = detail.value;
  const canDecide =
    approval.status === 'pending' &&
    inbox.status === 'fulfilled' &&
    inbox.value.some((item) => item.requestId === approval.requestId);
  return { approval, canDecide };
}
