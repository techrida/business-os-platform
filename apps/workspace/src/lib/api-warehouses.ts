import 'server-only';

import {
  type CreateWarehouseBody,
  type CreateWarehouseLocationBody,
  type UpdateWarehouseBody,
  type UpdateWarehouseLocationBody,
  type WarehouseLocationView,
  type WarehouseStatus,
  type WarehouseView,
} from '@bos/contracts';
import type { Session } from './session';

/** `GET /v1/inventory/warehouses`: the entity's warehouses with their locations, the default first. */
export function listWarehouses(
  session: Session,
  query: { status?: readonly WarehouseStatus[] },
): Promise<WarehouseView[]> {
  throw new Error('not implemented');
}

/** `GET /v1/inventory/warehouses/:id`: one warehouse and its locations. */
export function getWarehouse(session: Session, id: string): Promise<WarehouseView> {
  throw new Error('not implemented');
}

/** `POST /v1/inventory/warehouses`: the new warehouse with MAIN, QUARANTINE and TRANSIT. */
export function createWarehouse(
  session: Session,
  body: CreateWarehouseBody,
  idempotencyKey: string,
): Promise<WarehouseView> {
  throw new Error('not implemented');
}

/** `PATCH /v1/inventory/warehouses/:id`: name, address, or made the default. */
export function updateWarehouse(
  session: Session,
  id: string,
  body: UpdateWarehouseBody,
  idempotencyKey: string,
): Promise<WarehouseView> {
  throw new Error('not implemented');
}

/** `POST /v1/inventory/warehouses/:id/retire`: no longer offered when stock is received or moved. */
export function retireWarehouse(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<WarehouseView> {
  throw new Error('not implemented');
}

/** `POST /v1/inventory/warehouses/:id/locations`: a new storage location. */
export function createWarehouseLocation(
  session: Session,
  warehouseId: string,
  body: CreateWarehouseLocationBody,
  idempotencyKey: string,
): Promise<WarehouseLocationView> {
  throw new Error('not implemented');
}

/** `PATCH /v1/inventory/warehouses/:id/locations/:locationId`: rename, retire or restore. */
export function updateWarehouseLocation(
  session: Session,
  warehouseId: string,
  locationId: string,
  body: UpdateWarehouseLocationBody,
  idempotencyKey: string,
): Promise<WarehouseLocationView> {
  throw new Error('not implemented');
}
