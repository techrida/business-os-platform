import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { getDocument } from '@/components/p2/crm/verification-api';
import { fileOf } from '@/components/p2/crm/verification-file';
import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Page, Breadcrumb, PageHeader } from '@/components/ui/page';
import { getPayoutBatch } from '@/lib/api-payout-batches';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';

import { BatchActions } from '../_components/batch-actions';
import { BatchDetail } from '../_components/batch-detail';
import { batchFailure } from '../_lib/failure';
import { BATCH_STATUS } from '../_lib/model';

export const metadata: Metadata = { title: 'Payment batch · Business OS' };
export const dynamic = 'force-dynamic';

export default async function BatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/payables/batches/${id}`);
  let batch;
  try {
    batch = await getPayoutBatch(session, id);
  } catch (err) {
    const failure = batchFailure(err);
    if (failure.status === 404) notFound();
    const apiMessage =
      err instanceof ApiError
        ? (err.body as { error?: { message?: unknown } } | null)?.error?.message
        : undefined;
    const message =
      err instanceof ApiError &&
      err.status === 403 &&
      apiMessage === 'Your roles do not include salary payments'
        ? 'Your roles do not include salary payments.'
        : failure.message;
    return (
      <Page>
        <Alert tone={failure.status === 403 ? 'info' : 'error'} role="alert">
          {message}
        </Alert>
      </Page>
    );
  }

  const grants = await getGrants(session);
  const [me, numberSystems] = await Promise.all([
    getMeOrNull(session.accessToken),
    getNumberSystems(),
  ]);
  const exportFile =
    batch.exportDocumentId === null
      ? null
      : await getDocument(session, batch.exportDocumentId)
          .then((document) => fileOf(document))
          .catch(() => null);
  const status = BATCH_STATUS[batch.status];
  return (
    <Page>
      <Breadcrumb
        items={[{ label: 'Payment batches', href: '/payables/batches' }, { label: batch.number }]}
      />
      <PageHeader
        title={batch.number}
        status={<span>{status.text}</span>}
        actions={
          <BatchActions
            key={`${batch.id}:${batch.version}`}
            batch={batch}
            canRecord={hasGrant(grants, 'payables.payout.record')}
            canConfirm={hasGrant(grants, 'payables.payout.confirm')}
            isPreparer={me?.id === batch.createdBy}
            keys={{ export: randomUUID(), confirm: randomUUID(), cancel: randomUUID() }}
          />
        }
      />
      <BatchDetail batch={batch} numberSystems={numberSystems} exportFile={exportFile} />
    </Page>
  );
}
