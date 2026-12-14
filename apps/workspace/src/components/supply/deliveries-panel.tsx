import Link from 'next/link';

import { deliveryFailure } from '@/app/(app)/inventory/deliveries/_lib/failure';
import { EmptyState } from '@/components/ui/empty-state';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { listDeliveryOrders } from '@/lib/api-deliveries';
import { requireStaffSession } from '@/lib/bff';
import { when } from '@/lib/kernel-format';

export async function DeliveriesPanel({
  salesOrderId,
  can,
}: {
  salesOrderId: string;
  can: (permission: string) => boolean;
}) {
  if (!can('inventory.stock.read')) return null;

  const session = await requireStaffSession(`/sales-orders/${salesOrderId}`);
  let items;
  try {
    ({ items } = await listDeliveryOrders(session, { salesOrderId, limit: 100, offset: 0 }));
  } catch (error) {
    return (
      <Panel title="Deliveries">
        <Alert tone="error" role="alert">
          {deliveryFailure(error, 'load').message}
        </Alert>
      </Panel>
    );
  }

  return (
    <Panel
      title="Deliveries"
      actions={
        can('inventory.delivery.prepare') ? (
          <LinkButton
            href={`/inventory/deliveries/new?salesOrderId=${encodeURIComponent(salesOrderId)}`}
          >
            Create delivery order
          </LinkButton>
        ) : undefined
      }
    >
      {items.length === 0 ? (
        <EmptyState title="No delivery orders yet" headingLevel={3}>
          Goods for this order are set aside on a delivery order.
        </EmptyState>
      ) : (
        <Table caption="Delivery orders for this sales order" minWidth={560}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>Status</Th>
              <Th>Dispatched</Th>
              <Th>Delivered</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((row) => (
              <tr key={row.id}>
                <Th scope="row">
                  <Link href={`/inventory/deliveries/${row.id}`}>{row.number ?? 'Draft'}</Link>
                </Th>
                <Td nowrap>
                  <StockStatusBadge kind="delivery" status={row.status} />
                </Td>
                <Td nowrap>{row.dispatchedAt ? when(row.dispatchedAt) : null}</Td>
                <Td>{row.status === 'delivered' ? 'Yes' : null}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}
