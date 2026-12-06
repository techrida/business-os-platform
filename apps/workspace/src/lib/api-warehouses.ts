import 'server-only';

import {
  WarehouseLocationViewSchema,
  WarehouseViewSchema,
  type CreateWarehouseBody,
  type CreateWarehouseLocationBody,
  type UpdateWarehouseBody,
  type UpdateWarehouseLocationBody,
  type WarehouseLocationView,
  type WarehouseStatus,
  type WarehouseView,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

const PATH = '/v1/inventory/warehouses';

/** `GET /v1/inventory/warehouses`: the entity's warehouses with their locations, the default first. */
export function listWarehouses(
  session: Session,
  query: { status?: readonly WarehouseStatus[] },
): Promise<WarehouseView[]> {
  const params = new URLSearchParams();
  for (const status of query.status ?? []) params.append('status', status);
  const text = params.toString();
  return call(session, text === '' ? PATH : `${PATH}?${text}`, z.array(WarehouseViewSchema));
}

/** `GET /v1/inventory/warehouses/:id`: one warehouse and its locations. */
export function getWarehouse(session: Session, id: string): Promise<WarehouseView> {
  return call(session, `${PATH}/${seg(id)}`, WarehouseViewSchema);
}

/** `POST /v1/inventory/warehouses`: the new warehouse with MAIN, QUARANTINE and TRANSIT. */
export function createWarehouse(
  session: Session,
  body: CreateWarehouseBody,
  idempotencyKey: string,
): Promise<WarehouseView> {
  return call(session, PATH, WarehouseViewSchema, jsonInit('POST', body, idempotencyKey));
}

/** `PATCH /v1/inventory/warehouses/:id`: name, address, or made the default. */
export function updateWarehouse(
  session: Session,
  id: string,
  body: UpdateWarehouseBody,
  idempotencyKey: string,
): Promise<WarehouseView> {
  return call(
    session,
    `${PATH}/${seg(id)}`,
    WarehouseViewSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

/** `POST /v1/inventory/warehouses/:id/retire`: no longer offered when stock is received or moved. */
export function retireWarehouse(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<WarehouseView> {
  return call(
    session,
    `${PATH}/${seg(id)}/retire`,
    WarehouseViewSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}

/** `POST /v1/inventory/warehouses/:id/locations`: a new storage location. */
export function createWarehouseLocation(
  session: Session,
  warehouseId: string,
  body: CreateWarehouseLocationBody,
  idempotencyKey: string,
): Promise<WarehouseLocationView> {
  return call(
    session,
    `${PATH}/${seg(warehouseId)}/locations`,
    WarehouseLocationViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `PATCH /v1/inventory/warehouses/:id/locations/:locationId`: rename, retire or restore. */
export function updateWarehouseLocation(
  session: Session,
  warehouseId: string,
  locationId: string,
  body: UpdateWarehouseLocationBody,
  idempotencyKey: string,
): Promise<WarehouseLocationView> {
  return call(
    session,
    `${PATH}/${seg(warehouseId)}/locations/${seg(locationId)}`,
    WarehouseLocationViewSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}
