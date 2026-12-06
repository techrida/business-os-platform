import type { ApprovalRequestDto } from '@bos/contracts';

import { DecisionForm } from '@/app/(app)/inbox/[id]/decision-form';
import { approvalSummary } from '@/app/(app)/procurement/requests/_lib/model';
import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';
import { documentNumberText, when } from '@/lib/kernel-format';

import { ApprovalActions } from './approval/approval-actions';
import { ApprovalTimeline } from './approval/approval-timeline';
import { waitingOn } from './approval/approval-waiting';
import styles from './record-approval-panel.module.css';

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
  const heading = props.title ?? 'Approval';
  const { approval } = props;
  if (approval === null) {
    return (
      <Panel title={heading}>
        <p className={styles.note}>Not submitted for approval yet.</p>
      </Panel>
    );
  }
  if (approval === 'failed') {
    return (
      <Panel title={heading}>
        <Alert tone="error" role="alert">
          Approval details could not be loaded.
        </Alert>
      </Panel>
    );
  }
  const description =
    approval.status === 'pending'
      ? `Waiting for a decision${waitingOn(approval.steps, approval.people)}.`
      : approvalSummary(
          approval.status,
          approval.decidedAt !== null ? when(approval.decidedAt) : null,
        );
  const { idempotencyKey, reloadHref } = props;
  const decide = props.canDecide && approval.status === 'pending';
  return (
    <Panel title={heading} description={description}>
      {approval.steps.length === 0 ? (
        <p className={styles.note}>No approval steps were planned.</p>
      ) : (
        <ApprovalTimeline steps={approval.steps} />
      )}
      <ApprovalActions actions={approval.actions} people={approval.people} />
      {decide && idempotencyKey !== undefined && reloadHref !== undefined ? (
        <div className={styles.decide}>
          <DecisionForm
            requestId={approval.requestId}
            documentNumber={documentNumberText(approval.documentNumber)}
            version={approval.version}
            idempotencyKey={idempotencyKey}
            reloadHref={reloadHref}
          />
        </div>
      ) : null}
    </Panel>
  );
}
