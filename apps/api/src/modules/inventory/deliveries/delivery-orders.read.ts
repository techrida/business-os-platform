// Reads of delivery orders (P7 unit S28; names/supply/api.md 3.14). Plain functions that run in the caller's
// transaction: the view, the list, the plan a new delivery order is made from, the quantity other delivery orders
// already hold per sales order line, and the customer's address snapshot. Bodies are filled in the implementation
// step; the signatures are fixed here for the tests.
import type {
  DeliveryOrderListItem,
  DeliveryOrderView,
  DeliveryPlanQuery,
  DeliveryPlanView,
  ListDeliveryOrdersQuery,
  PrintAddress,
} from '@bos/contracts';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export async function loadDeliveryOrderView(
  _tx: DbTransaction,
  _scope: TxScope,
  _id: string,
  _opts: { showCost: boolean; mayPrepare: boolean },
): Promise<DeliveryOrderView> {
  throw new Error('not implemented');
}

export async function listDeliveryOrders(
  _tx: DbTransaction,
  _scope: TxScope,
  _query: ListDeliveryOrdersQuery,
): Promise<{ rows: DeliveryOrderListItem[]; total: number }> {
  throw new Error('not implemented');
}

export async function loadDeliveryPlan(
  _tx: DbTransaction,
  _scope: TxScope,
  _query: DeliveryPlanQuery,
): Promise<DeliveryPlanView> {
  throw new Error('not implemented');
}

/** Planned and dispatched quantity per order line on delivery orders that are not cancelled, leaving one delivery order out. */
export async function takenByLine(
  _tx: DbTransaction,
  _scope: TxScope,
  _salesOrderLineIds: readonly string[],
  _excludeDeliveryOrderId: string | null,
): Promise<Map<string, string>> {
  throw new Error('not implemented');
}

/** The customer's address as a PrintAddress, from customers.address_line, address_city, country. */
export async function customerShipTo(
  _tx: DbTransaction,
  _scope: TxScope,
  _customerPartyId: string,
): Promise<PrintAddress> {
  throw new Error('not implemented');
}
