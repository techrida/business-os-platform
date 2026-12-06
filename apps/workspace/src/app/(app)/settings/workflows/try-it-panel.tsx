'use client';

import type { ApprovalFact } from '@bos/contracts';
import type { ReactElement } from 'react';

/** Try it: made-up facts in, the route a saved version and the version in use would plan out. Saves nothing. */
export function TryItPanel({
  workflowKey,
  documentType,
  version,
  publishedVersion,
  facts,
  people,
  groupNames,
}: {
  workflowKey: string;
  documentType: string;
  /** The saved version to try. */
  version: number;
  /** The version in use, tried beside it; null when none is published. */
  publishedVersion: number | null;
  facts: readonly ApprovalFact[];
  people: Readonly<Record<string, string>>;
  /** Group uuid to name (a planned step names its group by uuid). */
  groupNames: Readonly<Record<string, string>>;
}): ReactElement {
  void [workflowKey, documentType, version, publishedVersion, facts, people, groupNames];
  throw new Error('not implemented');
}
