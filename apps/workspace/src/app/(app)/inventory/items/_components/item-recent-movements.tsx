import type { CatalogItemType, StockMovementRow } from '@bos/contracts';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { listStockMovements } from '@/lib/api-stock';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { describeError } from '../../../settings/admin-errors';
import { MovementLedger } from '../../movements/_components/movement-ledger';

/** The item's last ten stock movements with the running balance. Only stock items, only for stock readers. */
export async function ItemRecentMovements({
  itemId,
  itemType,
}: {
  itemId: string;
  itemType: CatalogItemType;
}) {
  if (itemType !== 'stock') return null;
  const session = await requireStaffSession(`/inventory/items/${itemId}`);
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'inventory.stock.read')) return null;

  let items: StockMovementRow[];
  try {
    ({ items } = await listStockMovements(session, { itemId, limit: 10, offset: 0 }));
  } catch (err) {
    return (
      <Alert tone="error" role="alert">
        {describeError(err, 'view movements')}
      </Alert>
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState title="No movements in this period" headingLevel={3}>
        Movements appear here once goods are received.
      </EmptyState>
    );
  }
  return (
    <>
      <MovementLedger
        rows={items}
        showBalance
        showValue={hasGrant(grants, 'inventory.cost.read')}
      />
      <Link href={`/inventory/movements?itemId=${encodeURIComponent(itemId)}`}>All movements</Link>
    </>
  );
}
