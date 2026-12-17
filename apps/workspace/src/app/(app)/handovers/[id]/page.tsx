import { notFound } from 'next/navigation';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import { getHandover } from '@/lib/api-projects';
import { getSalesOrder } from '@/lib/api-billing';
import { ApiError } from '@/lib/api';
import { getDocument } from '@/components/p2/crm/verification-api';
import { fileOf } from '@/components/p2/crm/verification-file';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { handoverPeople } from '../people';
import { HandoverDetail } from './handover-detail';

export default async function DetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession('/handovers/' + id);
  let handover;
  try {
    handover = await getHandover(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Page>
        <PageHeader title="Sales handover" />
        <Alert tone="error" title="Handover could not load">
          Check your access or reload the page.
        </Alert>
      </Page>
    );
  }
  const [grants, me, people, order] = await Promise.all([
    getGrants(session),
    getMeOrNull(session.accessToken),
    handoverPeople(session).catch(() => []),
    getSalesOrder(session, handover.salesOrderId).catch(() => null),
  ]);
  const evidenceIds = [
    ...new Set([
      ...handover.checklist.flatMap((item) => item.documentIds),
      ...(order?.evidence.map((item) => item.documentId) ?? []),
    ]),
  ];
  const files = (
    await Promise.all(
      evidenceIds.map(async (documentId) => {
        try {
          return fileOf(await getDocument(session, documentId));
        } catch {
          return null;
        }
      }),
    )
  ).filter((file) => file !== null);
  return (
    <HandoverDetail
      key={handover.id}
      handover={handover}
      isProposedPm={me?.id !== null && me?.id === handover.proposedProjectManagerUserId}
      orderReference={order?.order.number ?? handover.salesOrderId}
      contract={order?.contract ?? null}
      people={people}
      files={files}
      availableEvidence={order?.evidence.map((item) => item.documentId) ?? []}
      canWrite={hasGrant(grants, 'project.handover.write')}
      canUploadEvidence={hasGrant(grants, 'sales_order.mark_billable')}
      canSubmit={hasGrant(grants, 'project.handover.submit')}
      canDecide={hasGrant(grants, 'project.handover.decide')}
      canReassign={hasGrant(grants, 'project.reassign_pm')}
    />
  );
}
