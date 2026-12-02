import type { ComponentProps } from 'react';
import { p5Id } from '@bos/contracts';
import { notFound } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { PageHeader } from '@/components/ui/page';
import { fileOf } from '@/components/p2/crm/verification-file';
import { ApiError } from '@/lib/api';
import { listUatSessions } from '@/lib/api-cr-uat';
import { getApprovalRequest } from '@/lib/api-kernel';
import { getPmDocument, listMilestones } from '@/lib/api-pm';
import { getProject } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { userNames } from '@/lib/business-labels';
import { getGrants } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import { uatCapabilities } from './access';
import { UatView } from './_components/uat-view';

export const dynamic = 'force-dynamic';

export default async function UatPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!p5Id.safeParse(id).success) notFound();
  const session = await requireStaffSession(`/projects/${id}/uat`);
  let data: ComponentProps<typeof UatView>;
  try {
    const [project, packages, milestones, grants, me] = await Promise.all([
      getProject(session, id),
      listUatSessions(session, id),
      listMilestones(session, id),
      getGrants(session),
      getMeOrNull(session.accessToken),
    ]);
    const observations = packages.flatMap((pkg) => pkg.observations);
    const documentIds = [
      ...new Set([
        ...packages.flatMap((pkg) => pkg.documentIds),
        ...observations.flatMap((o) => o.documentIds),
      ]),
    ];
    const approvalIds = [
      ...new Set(
        observations.flatMap((o) => (o.waiverApprovalRequestId ? [o.waiverApprovalRequestId] : [])),
      ),
    ];
    const [fileEntries, approvalEntries, names] = await Promise.all([
      Promise.all(
        documentIds.map(
          async (documentId) =>
            [
              documentId,
              await getPmDocument(session, documentId).then(fileOf, (error: unknown) => {
                if (error instanceof ApiError && (error.status === 403 || error.status === 404))
                  return null;
                throw error;
              }),
            ] as const,
        ),
      ),
      Promise.all(
        approvalIds.map(async (approvalId) => {
          try {
            return [approvalId, await getApprovalRequest(session, approvalId)] as const;
          } catch (error) {
            if (error instanceof ApiError && error.status === 403)
              return [approvalId, null] as const;
            throw error;
          }
        }),
      ),
      packages.some((pkg) => pkg.signedOffByUserId)
        ? userNames(session)
        : new Map<string, string>(),
    ]);
    if (me?.id && me.displayName) names.set(me.id, me.displayName);
    for (const [, approval] of approvalEntries) {
      for (const person of approval?.people ?? []) names.set(person.userId, person.name);
    }
    data = {
      projectId: project.id,
      sessions: packages,
      milestones: milestones.items.map((m) => ({ id: m.id, label: m.title })),
      capabilities: uatCapabilities(project, grants, me?.id),
      approvals: Object.fromEntries(approvalEntries),
      files: Object.fromEntries(fileEntries),
      names: Object.fromEntries(names),
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <>
        <PageHeader headingLevel={2} title="UAT packages" />
        <Alert role="alert" tone="error">
          {error instanceof ApiError && error.status === 403
            ? 'You do not have access to UAT on this project.'
            : 'UAT packages could not be loaded. Refresh the page to try again.'}
        </Alert>
      </>
    );
  }
  return <UatView {...data} />;
}
