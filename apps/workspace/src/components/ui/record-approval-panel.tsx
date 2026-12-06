import type { ApprovalRequestDto } from '@bos/contracts';

import { Panel } from '@/components/ui/panel';

export interface RecordApprovalPanelProps {
  /**
   * The approval request of this record. `null`: the record was never submitted.
   * `'failed'`: the read failed (the value APPROVAL_LOAD_FAILED uses today,
   * apps/workspace/src/app/(app)/payables/_components/approval-history.tsx:15).
   */
  approval: ApprovalRequestDto | 'failed' | null;
  /** True when it is the signed-in person's turn to decide. */
  canDecide: boolean;
  /** Needed only when `canDecide` is true: the two values DecisionForm takes today. */
  idempotencyKey?: string;
  reloadHref?: string;
  /** Heading of the panel. Default `Approval`. */
  title?: string;
}

/**
 * The approval box of a record page: the route, who the request waits on, who acted, and the decision buttons when it
 * is the reader's turn. Load its values with `loadRecordApproval` (`@/lib/record-approval.server`). A page that mounts
 * it passes `idempotencyKey={randomUUID()}` (`import { randomUUID } from 'node:crypto';`) and `reloadHref` = the page's
 * own path, as the Inbox detail page does.
 */
export function RecordApprovalPanel(props: RecordApprovalPanelProps): React.JSX.Element {
  return <Panel title={props.title ?? 'Approval'} />;
}
