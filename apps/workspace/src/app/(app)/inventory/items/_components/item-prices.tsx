import type { CatalogItemPrice } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

/** The id of the price in force today for each currency: the newest one that has started (Kathmandu day). */
function inForce(prices: readonly CatalogItemPrice[], today: string): Set<string> {
  const best = new Map<string, CatalogItemPrice>();
  for (const price of prices) {
    if (price.effectiveFrom > today) continue;
    const held = best.get(price.currency);
    if (held === undefined || price.effectiveFrom > held.effectiveFrom)
      best.set(price.currency, price);
  }
  return new Set([...best.values()].map((p) => p.id));
}

/** The item's dated sale prices. Prices are added, never changed. */
export function ItemPrices({ prices }: { prices: readonly CatalogItemPrice[] }) {
  if (prices.length === 0) {
    return (
      <EmptyState title="No prices yet" headingLevel={3}>
        Add a price to show it on new documents.
      </EmptyState>
    );
  }
  const current = inForce(prices, kathmanduDateString(new Date()));
  return (
    <Table caption="Prices" minWidth={480}>
      <thead>
        <tr>
          <Th>Currency</Th>
          <Th align="end">Price</Th>
          <Th>From</Th>
          <Th>Added</Th>
        </tr>
      </thead>
      <tbody>
        {prices.map((price) => (
          <tr key={price.id}>
            <Td nowrap>
              {price.currency}
              {current.has(price.id) ? (
                <>
                  {' '}
                  <Badge tone="success">In force</Badge>
                </>
              ) : null}
            </Td>
            <Td align="end" nowrap>
              {money(price.unitPrice, price.currency)}
            </Td>
            <Td nowrap>{when(price.effectiveFrom, 'date')}</Td>
            <Td nowrap>{when(price.createdAt, 'date')}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
