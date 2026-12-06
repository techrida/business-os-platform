import 'server-only';

import type { ApprovalRequestDto } from '@bos/contracts';

import type { Session } from '@/lib/session';

export interface RecordApproval {
  approval: ApprovalRequestDto | 'failed' | null;
  canDecide: boolean;
}

/** `requestId` null means the record has no approval request. */
export function loadRecordApproval(
  _session: Session,
  _requestId: string | null,
): Promise<RecordApproval> {
  return Promise.reject(new Error('not implemented'));
}
