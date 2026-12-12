import type { DeliveryOrderStatus, DeliveryOrderView } from '@bos/contracts';
import { Dec } from '@bos/locale';

export const DELIVERIES_PATH = '/inventory/deliveries';

export const NO_STOCK_ACCESS = 'Your roles do not include stock.';

export const NO_PREPARE_ACCESS =
  'Preparing delivery orders is for the warehouse, PMO and operations. Ask an administrator if you need it.';

export const DELIVERY_STATUS_LABEL: Readonly<Record<DeliveryOrderStatus, string>> = {
  draft: 'Draft',
  reserved: 'Reserved',
  dispatched: 'Dispatched',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

export function deliveryHeading(view: Pick<DeliveryOrderView, 'number'>): string {
  return view.number === null ? 'Draft delivery order' : `Delivery order ${view.number}`;
}

/** '2.5000' -> '2.5', '3.0000' -> '3'. */
export function quantityText(value: string): string {
  return new Dec(value).toDecimalPlaces(4).toString();
}

/** The whole-number count of a serial line ('2.0000' -> 2); 0 when not whole. */
export function serialCount(quantity: string): number {
  const count = new Dec(quantity);
  return count.isInteger() ? count.toNumber() : 0;
}
