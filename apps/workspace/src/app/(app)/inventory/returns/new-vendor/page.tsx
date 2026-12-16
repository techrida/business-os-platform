import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getVendorReturnSource } from '@/lib/api-stock-returns';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { VendorReturnForm } from '../_components/vendor-return-form';
import { returnFailure } from '../_lib/failure';
import { NO_RETURN_ACCESS, RETURNS_PATH } from '../_lib/model';

export const metadata: Metadata = { title: 'Return to vendor · Business OS' };
export const dynamic = 'force-dynamic';

export default async function NewVendorReturnPage({
  searchParams,
}: {
  searchParams: Promise<{ receiptId?: string | string[]; returnLineId?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawReceipt = Array.isArray(params.receiptId) ? params.receiptId[0] : params.receiptId;
  const rawLine = Array.isArray(params.returnLineId) ? params.returnLineId[0] : params.returnLineId;
  const hasReceipt = rawReceipt !== undefined && isGuid(rawReceipt);
  const hasLine = rawLine !== undefined && isGuid(rawLine);
  const session = await requireStaffSession(RETURNS_PATH + '/new-vendor');
  const can = await getPermissionCheck(session);
  const frame = (children: ReactNode) => (
    <Page width="narrow">
      <Breadcrumb
        items={[
          { label: 'Returns', href: `${RETURNS_PATH}?kind=vendor` },
          { label: 'Return to vendor' },
        ]}
      />
      <PageHeader title="Return to vendor" />
      {children}
    </Page>
  );
  if (!can('inventory.return.manage')) {
    return frame(<Alert tone="info" role="status" title={NO_RETURN_ACCESS} />);
  }
  if (hasReceipt === hasLine) notFound();
  const query = hasReceipt ? { receiptId: rawReceipt } : { returnLineId: rawLine! };

  let source: Awaited<ReturnType<typeof getVendorReturnSource>>;
  try {
    source = await getVendorReturnSource(session, query);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    if (error instanceof ApiError && error.status === 409) {
      const backHref = hasReceipt
        ? `/procurement/receipts/${encodeURIComponent(rawReceipt)}`
        : `${RETURNS_PATH}?kind=vendor`;
      return frame(
        <Alert
          tone="info"
          role="status"
          actions={<Link href={backHref}>{hasReceipt ? 'Back to the receipt' : 'Back to returns'}</Link>}
        >
          {returnFailure(error, 'load').message}
        </Alert>,
      );
    }
    return frame(
      <Alert
        tone="error"
        role="alert"
        actions={<Link href={RETURNS_PATH}>Back to returns</Link>}
      >
        {returnFailure(error, 'load').message}
      </Alert>,
    );
  }
  const cancelHref = hasReceipt
    ? `/procurement/receipts/${encodeURIComponent(rawReceipt)}`
    : `${RETURNS_PATH}?kind=vendor`;
  return frame(
    <VendorReturnForm source={source} idempotencyKey={randomUUID()} cancelHref={cancelHref} />,
  );
}
