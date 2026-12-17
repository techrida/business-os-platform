// Pure rules of delivery orders (P7 unit S28; names/supply/api.md 3.14): the error shapes, the over-delivery
// constraint match, the remaining quantity and the actions the caller may take now.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/deliveries/delivery-order.rules.test.ts
import type { DeliveryOrderStatus, DeliveryOrderView } from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const DELIVERY_ORDER_SERIES = 'DO';
export const DELIVERY_ORDER_AUDIT_ENTITY = 'delivery_orders';
export const OVER_DELIVERY_MESSAGE = 'The delivery is more than the quantity still to deliver';

export function notFound(
  what: 'Delivery order' | 'Sales order' | 'Order line' | 'Warehouse' | 'Location' | 'Item',
): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: `${what} not found` });
}

export function invalidTransition(message: string): ConflictException {
  return new ConflictException({ code: 'invalid_transition', message });
}

export function unprocessable(message: string): UnprocessableEntityException {
  return new UnprocessableEntityException({ code: 'unprocessable', message });
}

export function overDelivery(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'over_delivery',
    message: OVER_DELIVERY_MESSAGE,
  });
}

/** True when the error (or its cause) is the 23514 raised by delivery_order_lines_guard. */
export function isOverDeliveryError(error: unknown): boolean {
  const cause =
    (error as { cause?: { code?: string; constraint?: string } } | null)?.cause ??
    (error as { code?: string; constraint?: string } | null);
  return cause?.code === '23514' && cause.constraint === 'delivery_order_lines_over_delivery';
}

/** max(0, ordered - planned - dispatched), 4 places; planned and dispatched exclude one delivery order when asked. */
export function remainingQuantity(ordered: string, planned: string, dispatched: string): string {
  return Dec.max(0, new Dec(ordered).minus(planned).minus(dispatched)).toFixed(4);
}

/** What the caller may do now; later units add their own actions without changing these transitions. */
export function deliveryCan(
  status: DeliveryOrderStatus,
  mayPrepare: boolean,
  mayDispatch = false,
  mayAcknowledge = false,
  mayReturn = false,
): DeliveryOrderView['can'] {
  const draft = mayPrepare && status === 'draft';
  return {
    edit: draft,
    reserve: draft,
    release: mayPrepare && status === 'reserved',
    cancel: mayPrepare && (status === 'draft' || status === 'reserved'),
    dispatch: mayDispatch && status === 'reserved',
    acknowledge: mayAcknowledge && status === 'dispatched',
    openReturn: mayReturn && (status === 'dispatched' || status === 'delivered'),
  };
}
