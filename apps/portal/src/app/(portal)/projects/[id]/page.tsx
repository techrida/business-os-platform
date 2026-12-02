import type { Permission } from '@bos/contracts';
import { notFound, redirect } from 'next/navigation';

import { ApiError, getMe } from '@/lib/api';
import {
  getPortalProject,
  isUuid,
  listPortalChangeRequests,
  listPortalProjectComments,
  listPortalProjectDocuments,
  listPortalProjectMilestones,
  listPortalUatSessions,
} from '@/lib/api-projects';
import { getPortalDisplay } from '@/lib/portal-display';
import { getSession, type Session } from '@/lib/session';

import { ProjectDetailView, type ProjectCapabilities } from '../_components/project-detail-view';

export const dynamic = 'force-dynamic';

/** The caller's live grants. When the lookup fails the page offers no action rather than guess them from the role. */
async function capabilities(session: Session): Promise<ProjectCapabilities | null> {
  const me = await getMe(session).catch((error: unknown) => {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) throw error;
    return null;
  });
  if (me === null) return null;
  const has = (permission: Permission) =>
    !!me.permissions?.some((grant) => grant.permission === permission);
  return {
    canSignOff: has('portal.uat.sign_off'),
    canApproveCr: has('portal.change_request.approve'),
    canSubmitCr: has('portal.change_request.submit'),
    canUpload: has('portal.document.upload'),
    canComment: has('portal.project.comment'),
  };
}

/** Discussion has its own permission; a customer who may read the project but not comment still sees it. */
async function discussion(session: Session, id: string) {
  try {
    return await listPortalProjectComments(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return [];
    throw error;
  }
}

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const session = await getSession();
  const login = `/auth/login?returnTo=${encodeURIComponent(`/projects/${id}`)}`;
  if (!session) redirect(login);
  if (session.orgKind !== 'customer') redirect('/vendor');

  const [project, milestones, documents, comments, requests, sessions, display, access] =
    await Promise.all([
      getPortalProject(session, id),
      listPortalProjectMilestones(session, id),
      listPortalProjectDocuments(session, id),
      discussion(session, id),
      listPortalChangeRequests(session, id),
      listPortalUatSessions(session, id),
      getPortalDisplay(session),
      capabilities(session),
    ]).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) redirect(login);
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) notFound();
      throw error;
    });

  return (
    <ProjectDetailView
      project={project}
      milestones={milestones}
      documents={documents}
      comments={comments}
      requests={requests}
      sessions={sessions}
      display={display}
      capabilities={access}
    />
  );
}
