import 'server-only';

import type { PortalProjectSummary, PortalSharedDocument } from '@bos/contracts';
import { cache } from 'react';

import type { Session } from '@/lib/session';

export const HOME_PROJECT_LIMIT = 10;
export const HOME_DOCUMENT_PROJECTS = 5;
export const HOME_DOCUMENT_LIMIT = 5;

// One read per request: the Home page and two to-do sources share it (React cache keys on the session object).
export const homeProjects = cache(async (_session: Session): Promise<PortalProjectSummary[]> => {
  throw new Error('not implemented');
});

export interface RecentDocument {
  document: PortalSharedDocument;
  project: PortalProjectSummary;
}

export async function recentDocuments(
  _session: Session,
  _projects: readonly PortalProjectSummary[],
): Promise<RecentDocument[]> {
  throw new Error('not implemented');
}
