import type { ReactElement } from 'react';

import type { WorkflowVersion } from '@/lib/api-admin';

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
  void [workflowKey, workflowName, versions, canRestore, canPublish, people, groups];
  throw new Error('not implemented');
}
