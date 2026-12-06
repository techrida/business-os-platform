import type { CatalogItemType } from '@bos/contracts';

import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';

/** Stock of the item by warehouse. Only stock items hold stock; the stock unit fills the body. */
export function ItemStockPanel({
  itemId: _itemId,
  itemType,
}: {
  itemId: string;
  itemType: CatalogItemType;
}) {
  if (itemType !== 'stock') return null;
  return (
    <Panel title="Stock by warehouse">
      <EmptyState title="No stock yet" headingLevel={3}>
        Stock appears here once goods are received.
      </EmptyState>
    </Panel>
  );
}
