import 'server-only';

import {
  DeliveryOrderListItemSchema,
  DeliveryOrderViewSchema,
  DeliveryPlanViewSchema,
  type CancelDeliveryOrderBody,
  type CreateDeliveryOrderBody,
  type DeliveryOrderListItem,
  type DeliveryOrderStatus,
  type DeliveryOrderVersionBody,
  type DeliveryOrderView,
  type DeliveryPlanView,
  type ReserveDeliveryOrderBody,
  type UpdateDeliveryOrderBody,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

// Typed calls from the workspace BFF to the S28 delivery order routes (`/v1/inventory/delivery-orders`).
// Server-only: every call carries the user's access token. The writes take the Idempotency-Key as a
// required argument, so a missing key is a compile error. S29 adds its functions to this file.

const DELIVERY_ORDERS_PATH = '/v1/inventory/delivery-orders';

export interface DeliveryListParams {
  q?: string;
  status?: readonly DeliveryOrderStatus[];
  salesOrderId?: string;
  warehouseId?: readonly string[];
  plannedOn?: string;
  limit: number;
  offset: number;
}

/** `GET /v1/inventory/delivery-orders` (needs `inventory.stock.read`): one page of delivery orders and the match count. */
export function listDeliveryOrders(
  session: Session,
  params: DeliveryListParams,
): Promise<{ items: DeliveryOrderListItem[]; total: number }> {
  return callList(
    session,
    listQuery(DELIVERY_ORDERS_PATH, {
      q: params.q,
      status: params.status,
      salesOrderId: params.salesOrderId,
      warehouseId: params.warehouseId,
      plannedOn: params.plannedOn,
      limit: params.limit,
      offset: params.offset,
    }),
    DeliveryOrderListItemSchema,
  );
}

/** `GET /v1/inventory/delivery-orders/:id` (needs `inventory.stock.read`); 404 outside the acting entity. */
export function getDeliveryOrder(session: Session, id: string): Promise<DeliveryOrderView> {
  return call(session, `${DELIVERY_ORDERS_PATH}/${seg(id)}`, DeliveryOrderViewSchema);
}

/** `GET /v1/inventory/delivery-orders/plan` (needs `inventory.delivery.prepare`): the lines a new delivery order can take. */
export function getDeliveryPlan(
  session: Session,
  query: { salesOrderId: string } | { salesOrderNumber: string },
): Promise<DeliveryPlanView> {
  return call(
    session,
    listQuery(
      `${DELIVERY_ORDERS_PATH}/plan`,
      'salesOrderId' in query
        ? { salesOrderId: query.salesOrderId }
        : { salesOrderNumber: query.salesOrderNumber },
    ),
    DeliveryPlanViewSchema,
  );
}

/** `POST /v1/inventory/delivery-orders` (needs `inventory.delivery.prepare`). */
export function createDeliveryOrder(
  session: Session,
  body: CreateDeliveryOrderBody,
  idempotencyKey: string,
): Promise<DeliveryOrderView> {
  return call(
    session,
    DELIVERY_ORDERS_PATH,
    DeliveryOrderViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `PATCH /v1/inventory/delivery-orders/:id` (needs `inventory.delivery.prepare`). */
export function updateDeliveryOrder(
  session: Session,
  id: string,
  body: UpdateDeliveryOrderBody,
  idempotencyKey: string,
): Promise<DeliveryOrderView> {
  return call(
    session,
    `${DELIVERY_ORDERS_PATH}/${seg(id)}`,
    DeliveryOrderViewSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

/** `POST /v1/inventory/delivery-orders/:id/reserve` (needs `inventory.delivery.prepare`). */
export function reserveDeliveryOrder(
  session: Session,
  id: string,
  body: ReserveDeliveryOrderBody,
  idempotencyKey: string,
): Promise<DeliveryOrderView> {
  return call(
    session,
    `${DELIVERY_ORDERS_PATH}/${seg(id)}/reserve`,
    DeliveryOrderViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `POST /v1/inventory/delivery-orders/:id/release` (needs `inventory.delivery.prepare`). */
export function releaseDeliveryOrder(
  session: Session,
  id: string,
  body: DeliveryOrderVersionBody,
  idempotencyKey: string,
): Promise<DeliveryOrderView> {
  return call(
    session,
    `${DELIVERY_ORDERS_PATH}/${seg(id)}/release`,
    DeliveryOrderViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `POST /v1/inventory/delivery-orders/:id/cancel` (needs `inventory.delivery.prepare`). */
export function cancelDeliveryOrder(
  session: Session,
  id: string,
  body: CancelDeliveryOrderBody,
  idempotencyKey: string,
): Promise<DeliveryOrderView> {
  return call(
    session,
    `${DELIVERY_ORDERS_PATH}/${seg(id)}/cancel`,
    DeliveryOrderViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
