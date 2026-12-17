import { randomUUID } from 'node:crypto';

import { Dec } from '@bos/locale';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getDeliveryOrder } from '@/lib/api-deliveries';
import { getStockReturn, listStockReturns } from '@/lib/api-stock-returns';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { CustomerReturnForm } from '../_components/customer-return-form';
import { returnFailure } from '../_lib/failure';
import { NO_RETURN_ACCESS, RETURNS_PATH } from '../_lib/model';

export const metadata: Metadata = { title: 'Return from customer · Business OS' };
export const dynamic = 'force-dynamic';

export default async function NewCustomerReturnPage({
  searchParams,
}: {
  searchParams: Promise<{ deliveryOrderId?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawId = Array.isArray(params.deliveryOrderId)
    ? params.deliveryOrderId[0]
    : params.deliveryOrderId;
  const session = await requireStaffSession(RETURNS_PATH + '/new');
  const can = await getPermissionCheck(session);
  const frame = (children: ReactNode) => (
    <Page width="narrow">
      <Breadcrumb
        items={[{ label: 'Returns', href: RETURNS_PATH }, { label: 'Return from customer' }]}
      />
      <PageHeader title="Return from customer" />
      {children}
    </Page>
  );
  if (!can('inventory.return.manage')) {
    return frame(<Alert tone="info" role="status" title={NO_RETURN_ACCESS} />);
  }
  if (rawId === undefined || !isGuid(rawId)) notFound();
  const deliveryOrderId = rawId;

  let order: Awaited<ReturnType<typeof getDeliveryOrder>>;
  try {
    order = await getDeliveryOrder(session, deliveryOrderId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return frame(
      <Alert tone="error" role="alert">
        {returnFailure(error, 'load').message}
      </Alert>,
    );
  }
  if (!order.can.openReturn) {
    return frame(
      <Alert
        tone="info"
        role="status"
        title="Goods can be returned only from a dispatched delivery order."
        actions={
          <Link href={`/inventory/deliveries/${deliveryOrderId}`}>Back to delivery order</Link>
        }
      />,
    );
  }

  let returned: Record<string, { quantity: string; serialIds: string[] }> = {};
  try {
    const list = await listStockReturns(session, {
      kind: ['customer'],
      deliveryOrderId,
      limit: 100,
      offset: 0,
    });
    const live = await Promise.all(
      list.items
        .filter((row) => row.status !== 'cancelled')
        .map((row) => getStockReturn(session, row.id)),
    );
    returned = {};
    for (const view of live) {
      for (const line of view.lines) {
        if (line.deliveryOrderLineId === null) continue;
        const current = returned[line.deliveryOrderLineId] ?? { quantity: '0', serialIds: [] };
        returned[line.deliveryOrderLineId] = {
          quantity: new Dec(current.quantity).plus(new Dec(line.quantity)).toFixed(4),
          serialIds: [...current.serialIds, ...line.serials.map((serial) => serial.id)],
        };
      }
    }
  } catch (error) {
    return frame(
      <Alert tone="error" role="alert">
        {returnFailure(error, 'load').message}
      </Alert>,
    );
  }

  return frame(
    <CustomerReturnForm
      order={{
        id: order.id,
        number: order.number,
        customerName: order.customerName,
        lines: order.lines,
      }}
      returned={returned}
      idempotencyKey={randomUUID()}
    />,
  );
}
