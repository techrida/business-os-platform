import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { Permission } from '@bos/contracts';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { RecordHistoryLink } from '@/components/ui/record-history-link';
import { getPayoutBatch } from '@/lib/api-payout-batches';
import { getPayout, type PayoutDetail as PayoutDetailDto } from '@/lib/api-payouts';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';

import { PayoutActions } from '../_components/payout-actions';
import { PayoutDetail } from '../_components/payout-detail';
import { loadProofs, ProofList } from '../_components/proof-list';
import { VendorAdvancePanel } from '../_components/vendor-advance-panel';
import { payoutFailure } from '../_lib/failure';
import { PAYOUT_STATUS } from '../_lib/model';

export const metadata: Metadata = { title: 'Payment · Business OS' };
export const dynamic = 'force-dynamic';

export default async function PayoutPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/payables/payouts/${id}`);
  const grants = await getGrants(session);
  const may =
    hasGrant(grants, 'payables.payout.record') || hasGrant(grants, 'payables.payout.confirm');
  if (!may)
    return (
      <Page>
        <Alert tone="info" role="alert">
          Your roles do not include payments made.
        </Alert>
      </Page>
    );
  const numberSystemsRead = getNumberSystems();
  let payout: PayoutDetailDto;
  try {
    payout = await getPayout(session, id);
  } catch (err) {
    const f = payoutFailure(err);
    if (f.status === 404) notFound();
    return (
      <Page>
        <Alert tone={f.status === 403 ? 'info' : 'error'} role="alert">
          {f.message}
        </Alert>
      </Page>
    );
  }
  // `recordedBy` is the app user id, which `/v1/me` names `id` (the session holds only the identity provider's `sub`).
  const [me, proofs, batch] = await Promise.all([
    getMeOrNull(session.accessToken),
    loadProofs(session, payout.proofDocumentIds),
    payout.batchId === null
      ? Promise.resolve(null)
      : getPayoutBatch(session, payout.batchId).catch(() => null),
  ]);
  const isRecorder = me?.id != null && me.id === payout.recordedBy;
  const title = payout.number ?? 'Recorded payment';
  const status = PAYOUT_STATUS[payout.status];
  const numberSystems = await numberSystemsRead;
  const can = (permission: string) => hasGrant(grants, permission as Permission);
  return (
    <Page>
      <Breadcrumb
        items={[{ label: 'Payments made', href: '/payables/payouts' }, { label: title }]}
      />
      <PageHeader
        title={title}
        status={<Badge tone={status.tone}>{status.text}</Badge>}
        actions={
          <PayoutActions
            key={`${payout.id}:${payout.version}`}
            payout={payout}
            batch={
              batch === null ? null : { id: batch.id, number: batch.number, status: batch.status }
            }
            canConfirm={hasGrant(grants, 'payables.payout.confirm')}
            isRecorder={isRecorder}
            keys={{
              confirm: randomUUID(),
              reject: randomUUID(),
              withdraw: randomUUID(),
              reverse: randomUUID(),
            }}
          />
        }
      />
      <RecordHistoryLink entityType="payouts" entityId={payout.id} can={can} />
      <PayoutDetail payout={payout} numberSystems={numberSystems} />
      {payout.status === 'confirmed' &&
      payout.lines.length === 1 &&
      payout.lines[0]?.sourceKind === 'advance' ? (
        <VendorAdvancePanel
          session={session}
          payout={payout}
          canApply={hasGrant(grants, 'payables.payout.record')}
        />
      ) : null}
      <ProofList proofs={proofs} />
    </Page>
  );
}
