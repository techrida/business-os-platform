import { randomUUID } from 'node:crypto';

import type { GlConfigChangeDto } from '@bos/contracts';
import Link from 'next/link';

import { Panel } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { when } from '@/lib/kernel-format';
import type { RecordApproval } from '@/lib/record-approval.server';

import { WithdrawButton } from './withdraw-button';

export interface PendingChangesProps {
  changes: readonly GlConfigChangeDto[];
  selectedId: string | null;
  approval: RecordApproval | null;
  canWrite: boolean;
}

/** Chart, role and link changes waiting for a second Finance person, with the approval of the one opened. */
export function PendingChanges({ changes, selectedId, approval, canWrite }: PendingChangesProps) {
  return (
    <Panel title="Waiting for approval">
      <ul>
        {changes.map((change) => (
          <li key={change.id}>
            <Link href={`/accounting/accounts?change=${encodeURIComponent(change.id)}`}>
              {change.summary}
            </Link>{' '}
            <span>
              Asked by {change.requestedByName} on {when(change.createdAt, 'date')}
            </span>
            {canWrite ? <WithdrawButton change={change} /> : null}
            {change.id === selectedId && approval !== null ? (
              <RecordApprovalPanel
                approval={approval.approval}
                canDecide={approval.canDecide}
                idempotencyKey={randomUUID()}
                reloadHref={`/accounting/accounts?change=${change.id}`}
                title="Approval"
              />
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
