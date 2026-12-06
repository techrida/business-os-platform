import 'server-only';

import type { PortalProjectSummary, PortalSharedDocument } from '@bos/contracts';
import { cache } from 'react';

import { listPortalProjectDocuments, listPortalProjects } from '@/lib/api-projects';
import type { Session } from '@/lib/session';

export const HOME_PROJECT_LIMIT = 10;
export const HOME_DOCUMENT_PROJECTS = 5;
export const HOME_DOCUMENT_LIMIT = 5;

// One read per request: the Home page and two to-do sources share it (React cache keys on the session object).
export const homeProjects = cache(async (session: Session): Promise<PortalProjectSummary[]> => {
  const projects = await listPortalProjects(session);
  return projects.filter((p) => p.status !== 'completed').slice(0, HOME_PROJECT_LIMIT);
});

export interface RecentDocument {
  document: PortalSharedDocument;
  project: PortalProjectSummary;
}

/** The newest files shared on the first few open projects; a project whose read fails is left out. */
export async function recentDocuments(
  session: Session,
  projects: readonly PortalProjectSummary[],
): Promise<RecentDocument[]> {
  const chosen = projects.slice(0, HOME_DOCUMENT_PROJECTS);
  const settled = await Promise.allSettled(
    chosen.map((p) => listPortalProjectDocuments(session, p.id)),
  );
  const rows = settled.flatMap((result, k) => {
    const project = chosen[k];
    if (result.status !== 'fulfilled' || !project) return [];
    return result.value.map((document) => ({ document, project }));
  });
  return rows
    .sort(
      (a, b) =>
        b.document.createdAt.localeCompare(a.document.createdAt) ||
        a.document.id.localeCompare(b.document.id),
    )
    .slice(0, HOME_DOCUMENT_LIMIT);
}
