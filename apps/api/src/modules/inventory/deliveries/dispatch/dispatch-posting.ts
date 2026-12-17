import {
  PostingEventV2Schema,
  SUPPLY_DISPATCH_CONFIRMED,
  type PostingComponent,
  type PostingEventV2,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';

import type { PostedMovement } from '../../stock/stock-ledger.types';

export interface DispatchPostingInput {
  deliveryOrderId: string;
  number: string;
  dispatchedOn: string;
  customerPartyId: string;
  projectId: string | null;
  movements: readonly PostedMovement[];
}

/** One `cogs` component per item category, positive amounts in NPR; zero-value categories are left out. */
export function dispatchComponents(input: DispatchPostingInput): PostingComponent[] {
  const byCategory = new Map<string, Dec>();
  for (const movement of input.movements) {
    const value = new Dec(movement.valueNpr).abs();
    const current = byCategory.get(movement.categoryId) ?? new Dec(0);
    byCategory.set(movement.categoryId, current.plus(value));
  }

  return [...byCategory.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([categoryId, value]) => {
      if (value.isZero()) return [];
      const amount = value.toFixed(2);
      return [
        {
          key: 'cogs',
          amount,
          amountNpr: amount,
          link: { ownerType: 'catalog_category', ownerId: categoryId },
          ...(input.projectId === null ? {} : { dims: { projectId: input.projectId } }),
        },
      ];
    });
}

export function dispatchPostingEvent(input: DispatchPostingInput): PostingEventV2 | null {
  const components = dispatchComponents(input);
  if (components.length === 0) return null;
  return PostingEventV2Schema.parse({
    eventType: SUPPLY_DISPATCH_CONFIRMED,
    sourceType: 'delivery_order',
    sourceId: input.deliveryOrderId,
    accountingDate: input.dispatchedOn,
    documentDate: input.dispatchedOn,
    documentNumber: input.number,
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'customer', id: input.customerPartyId },
    components,
  });
}
