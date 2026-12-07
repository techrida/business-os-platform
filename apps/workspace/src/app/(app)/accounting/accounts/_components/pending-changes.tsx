import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import type { GlConfigChangeDto } from '@bos/contracts';

import { FactList, Panel } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import type { RecordApproval } from '@/lib/record-approval.server';
import { snapshotEntries } from '@/lib/kernel-format';

import { WithdrawButton } from './withdraw-button';
import styles from '../accounts.module.css';

export interface PendingChangesProps {
  changes: readonly GlConfigChangeDto[];
  selectedId: string | null;
  approval: RecordApproval | null;
  canWrite: boolean;
}
export function PendingChanges({ changes, selectedId, approval, canWrite }: PendingChangesProps) {
  return (
    <Panel title="Waiting for approval">
      {changes.map((change) => (
        <div key={change.id} className={styles.change}>
          <Link href={`/accounting/accounts?change=${change.id}`}>{change.summary}</Link>
          <p>
            Asked by {change.requestedByName} on {change.createdAt.slice(0, 10)}
          </p>
          {canWrite && (
            <WithdrawButton id={change.id} version={change.version} keySeed={randomUUID()} />
          )}
          {selectedId === change.id && approval && (
            <>
              {approval.approval && approval.approval !== 'failed' && (
                <Panel title="Proposed change" headingLevel={3}>
                  <FactList
                    facts={snapshotEntries(
                      change.payload,
                      new Map(
                        (approval.approval.references ?? []).map((ref) => [
                          ref.id.toLowerCase(),
                          ref.name,
                        ]),
                      ),
                    ).map((row) => ({
                      key: row.key,
                      label: row.label,
                      value: row.block ? (
                        <pre className={styles.proposal}>{row.value}</pre>
                      ) : (
                        row.value
                      ),
                      wide: row.block,
                    }))}
                  />
                </Panel>
              )}
              <RecordApprovalPanel
                approval={approval.approval}
                canDecide={approval.canDecide}
                idempotencyKey={randomUUID()}
                reloadHref={`/accounting/accounts?change=${change.id}`}
                title="Approval"
              />
            </>
          )}
        </div>
      ))}
    </Panel>
  );
}
