import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';
import type { WorkflowVersion } from '@/lib/api-admin';

import adminStyles from '../admin.module.css';
import { formatInstant } from '../format';
import { publishVersionAction, restoreVersionAction } from './actions';
import { ActionButton, SoleEligiblePublishForm } from './panels';
import { SpecSummary } from './spec-summary';
import styles from './workflows.module.css';

const STATUS: Record<
  WorkflowVersion['status'],
  { tone: 'warning' | 'success' | 'neutral'; label: string }
> = {
  draft: { tone: 'warning', label: 'Draft' },
  published: { tone: 'success', label: 'Published' },
  retired: { tone: 'neutral', label: 'Retired' },
};

/**
 * What the Action cell of a draft says. Publishing needs a second person (F1-Q11): a Management member other than
 * whoever saved the draft. The API enforces it; this only explains it instead of offering a button that fails.
 */
function draftPublishBlock(v: WorkflowVersion, canPublish: boolean): string | null {
  if (v.createdBy === null) {
    return 'Saved before publishing needed a second person. Save it again as a new draft to publish it.';
  }
  if (v.savedByCaller) return 'You saved this draft, so another Management member publishes it.';
  if (!canPublish) return 'Waiting for a Management member other than its editor to publish it.';
  return null;
}

/** The versions of one workflow, newest first, with View spec, Publish and Restore. */
export function VersionHistory({
  workflowKey,
  workflowName,
  versions,
  canRestore,
  canPublish,
  people,
  groups,
}: {
  workflowKey: string;
  workflowName: string;
  versions: readonly WorkflowVersion[];
  /** approvals.definitions.write: offers Restore on retired versions. */
  canRestore: boolean;
  /** approvals.definitions.publish. */
  canPublish: boolean;
  /** User id to label, for "Saved by" and the spec summary. */
  people: Readonly<Record<string, string>>;
  /** Group key to name, for the spec summary. */
  groups: Readonly<Record<string, string>>;
}): ReactElement {
  const versionsDesc = [...versions].reverse();
  return (
    <Table
      caption={`Versions of ${workflowName}`}
      className={adminStyles.local ?? ''}
      minWidth={520}
    >
      <thead>
        <tr>
          <Th>Version</Th>
          <Th>Status</Th>
          <Th>Published</Th>
          <Th>Action</Th>
        </tr>
      </thead>
      <tbody>
        {versionsDesc.map((v) => (
          <tr key={v.id}>
            <Th scope="row" className={adminStyles.rowHead}>
              <span className={styles.versionName}>Version {v.version}</span>
              {v.createdBy ? (
                <span className={styles.hint}>
                  Saved by {v.createdByName ?? people[v.createdBy] ?? 'Name unavailable'}
                </span>
              ) : null}
              <details className={styles.specToggle}>
                <summary>
                  View spec
                  <span className="sr-only"> of version {v.version}</span>
                </summary>
                <div className={styles.specBody}>
                  <SpecSummary spec={v.spec} people={people} groups={groups} />
                </div>
              </details>
            </Th>
            <Td>
              <Badge tone={STATUS[v.status].tone}>{STATUS[v.status].label}</Badge>
              {v.status !== 'draft' ? (
                <span className={`${styles.hint} ${styles.readOnly}`}>Read-only</span>
              ) : null}
            </Td>
            <Td>
              {v.publishedAt ? (
                <time dateTime={v.publishedAt}>{formatInstant(v.publishedAt)}</time>
              ) : (
                <span className={styles.muted}>Not published</span>
              )}
            </Td>
            <Td>
              {v.status === 'draft' && canPublish && v.savedByCaller && v.publishSoleEligible ? (
                <SoleEligiblePublishForm
                  action={publishVersionAction}
                  fields={{ key: workflowKey, version: String(v.version) }}
                  hiddenLabel={`version ${v.version} of ${workflowName}`}
                />
              ) : v.status === 'draft' && draftPublishBlock(v, canPublish) ? (
                <span className={styles.hint}>{draftPublishBlock(v, canPublish)}</span>
              ) : v.status === 'draft' ? (
                <ActionButton
                  action={publishVersionAction}
                  fields={{ key: workflowKey, version: String(v.version) }}
                  label="Publish"
                  hiddenLabel={`version ${v.version} of ${workflowName}`}
                  variant="primary"
                  confirmText="New requests will use this version, and the version in use will be retired."
                />
              ) : v.status === 'retired' && canRestore ? (
                <ActionButton
                  action={restoreVersionAction}
                  fields={{ key: workflowKey, version: String(v.version) }}
                  label="Restore"
                  hiddenLabel={`version ${v.version} of ${workflowName}`}
                  variant="quiet"
                  confirmText={`A copy of version ${v.version} becomes a new draft. Nothing changes until someone other than you publishes it.`}
                />
              ) : (
                <span className={styles.muted}>
                  <span aria-hidden="true">-</span>
                  <span className="sr-only">No action available</span>
                </span>
              )}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
