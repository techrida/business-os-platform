import type { CatalogItemType, ItemAvailabilityView } from '@bos/contracts';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { getItemAvailability } from '@/lib/api-stock';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { describeError } from '../../../settings/admin-errors';
import { quantityText } from '../../stock/_lib/model';
import styles from './item-stock-panel.module.css';

function AllMovements({ itemId }: { itemId: string }) {
  return (
    <Link href={`/inventory/movements?itemId=${encodeURIComponent(itemId)}`}>All movements</Link>
  );
}

/** Stock of the item by warehouse, over storage locations. Only stock items hold stock. */
export async function ItemStockPanel({
  itemId,
  itemType,
}: {
  itemId: string;
  itemType: CatalogItemType;
}) {
  if (itemType !== 'stock') return null;
  const session = await requireStaffSession(`/inventory/items/${itemId}`);
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'inventory.stock.read')) {
    return (
      <Panel title="Stock by warehouse">
        <p className={styles.muted}>Your roles do not include stock levels.</p>
      </Panel>
    );
  }

  let view: ItemAvailabilityView;
  try {
    view = await getItemAvailability(session, itemId);
  } catch (err) {
    return (
      <Panel title="Stock by warehouse">
        <Alert tone="error" role="alert">
          {describeError(err, 'view stock')}
        </Alert>
      </Panel>
    );
  }

  return (
    <Panel title="Stock by warehouse">
      {view.warehouses.length === 0 ? (
        <EmptyState title="No stock yet" headingLevel={3}>
          Stock appears here once goods are received.
        </EmptyState>
      ) : (
        <>
          <Table caption="Stock by warehouse" minWidth={520}>
            <thead>
              <tr>
                <Th>Warehouse</Th>
                <Th align="end">On hand</Th>
                <Th align="end">Reserved</Th>
                <Th align="end">Available</Th>
              </tr>
            </thead>
            <tbody>
              {view.warehouses.map((w) => (
                <tr key={w.warehouseId}>
                  <Th scope="row">{`${w.warehouseCode} ${w.warehouseName}`}</Th>
                  <Td align="end">{quantityText(w.onHand)}</Td>
                  <Td align="end">{quantityText(w.reserved)}</Td>
                  <Td align="end">{quantityText(w.available)}</Td>
                </tr>
              ))}
              <tr>
                <Th scope="row">Total</Th>
                <Td align="end">{quantityText(view.totals.onHand)}</Td>
                <Td align="end">{quantityText(view.totals.reserved)}</Td>
                <Td align="end">{quantityText(view.totals.available)}</Td>
              </tr>
            </tbody>
          </Table>
          <AllMovements itemId={itemId} />
        </>
      )}
    </Panel>
  );
}
