// Pure rules of delivery orders (P7 unit S28; names/supply/api.md 3.14): the error shapes, the over-delivery
// constraint match, the remaining quantity and the actions the caller may take now.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/deliveries/delivery-order.rules.test.ts
import type { DeliveryOrderStatus, DeliveryOrderView } from '@bos/contracts';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const DELIVERY_ORDER_SERIES = 'DO';
export const DELIVERY_ORDER_AUDIT_ENTITY = 'delivery_orders';
export const OVER_DELIVERY_MESSAGE = 'The delivery is more than the quantity still to deliver';

export function notFound(
  _what: 'Delivery order' | 'Sales order' | 'Order line' | 'Warehouse' | 'Location' | 'Item',
): NotFoundException {
  throw new Error('not implemented');
}

export function invalidTransition(_message: string): ConflictException {
  throw new Error('not implemented');
}

export function unprocessable(_message: string): UnprocessableEntityException {
  throw new Error('not implemented');
}

export function overDelivery(): UnprocessableEntityException {
  throw new Error('not implemented');
}

/** True when the error (or its cause) is the 23514 raised by delivery_order_lines_guard. */
export function isOverDeliveryError(_error: unknown): boolean {
  throw new Error('not implemented');
}

/** max(0, ordered - planned - dispatched), 4 places; planned and dispatched exclude one delivery order when asked. */
export function remainingQuantity(_ordered: string, _planned: string, _dispatched: string): string {
  throw new Error('not implemented');
}

/** What the caller may do now. dispatch, acknowledge and openReturn stay false until S29 and S34 set them. */
export function deliveryCan(
  _status: DeliveryOrderStatus,
  _mayPrepare: boolean,
): DeliveryOrderView['can'] {
  throw new Error('not implemented');
}
