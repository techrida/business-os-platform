import type { CatalogItemType } from '@bos/contracts';
import Link from 'next/link';
import type { ReactElement } from 'react';

import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { listReorderRules } from '@/lib/api-reorder';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { quantityText } from '@/components/supply/format';

export async function ItemReorderPanel(props: {
  itemId: string;
  itemType: CatalogItemType;
}): Promise<ReactElement | null> {
  if (props.itemType !== 'stock') return null;
  const session = await requireStaffSession(`/inventory/items/${props.itemId}`);
  if (!hasGrant(await getGrants(session), 'inventory.reorder.manage')) return null;

  let rows;
  try {
    rows = (await listReorderRules(session, { itemId: props.itemId, limit: 100, offset: 0 })).items;
  } catch {
    return (
      <Panel title="Reorder rule">
        <p>Reorder rules could not be loaded.</p>
      </Panel>
    );
  }

  return (
    <Panel title="Reorder rule">
      {rows.length === 0 ? (
        <EmptyState title="No reorder rule yet" headingLevel={3} />
      ) : (
        <Table caption="Reorder rules" minWidth={760}>
          <thead>
            <tr>
              <Th>Warehouse</Th>
              <Th align="end">Minimum</Th>
              <Th align="end">Reorder quantity</Th>
              <Th align="end">Available</Th>
              <Th align="end">On order</Th>
              <Th>Active</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((rule) => (
              <tr key={rule.id}>
                <Th scope="row">{rule.warehouseCode}</Th>
                <Td align="end">
                  {quantityText(rule.minQuantity)} {rule.unitCode}
                </Td>
                <Td align="end">
                  {quantityText(rule.reorderQuantity)} {rule.unitCode}
                </Td>
                <Td align="end">
                  {quantityText(rule.available)} {rule.unitCode}
                </Td>
                <Td align="end">
                  {quantityText(rule.onOrder)} {rule.unitCode}
                </Td>
                <Td>{rule.active ? 'Yes' : 'No'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Link href="/inventory/reorder">Manage reorder rules</Link>
    </Panel>
  );
}
