// Warehouses and their locations (unit S21): the bodies of /v1/inventory/warehouses and the views it answers.
import { z } from 'zod';

import { PrintAddressSchema } from '../addresses.js';
import { multi } from '../list-query.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const expectedVersion = z.number().int().min(1);

export const WAREHOUSE_STATUSES = ['active', 'retired'] as const;
export const WarehouseStatusSchema = z.enum(WAREHOUSE_STATUSES);
export type WarehouseStatus = z.infer<typeof WarehouseStatusSchema>;

export const WAREHOUSE_LOCATION_KINDS = ['storage', 'quarantine', 'transit'] as const;
export const WarehouseLocationKindSchema = z.enum(WAREHOUSE_LOCATION_KINDS);
export type WarehouseLocationKind = z.infer<typeof WarehouseLocationKindSchema>;

export const CreateWarehouseBodySchema = z.strictObject({
  code: text(20),
  name: text(120),
  address: PrintAddressSchema.optional(),
  isDefault: z.boolean().optional(),
});
export type CreateWarehouseBody = z.infer<typeof CreateWarehouseBodySchema>;

export const UpdateWarehouseBodySchema = z.strictObject({
  name: text(120).optional(),
  address: PrintAddressSchema.nullable().optional(),
  isDefault: z.literal(true).optional(),
  expectedVersion,
});
export type UpdateWarehouseBody = z.infer<typeof UpdateWarehouseBodySchema>;

export const WarehouseVersionBodySchema = z.strictObject({ expectedVersion });
export type WarehouseVersionBody = z.infer<typeof WarehouseVersionBodySchema>;

/** A new location is always of kind `storage`; QUARANTINE and TRANSIT come with the warehouse. */
export const CreateWarehouseLocationBodySchema = z.strictObject({
  code: text(20),
  name: text(120),
});
export type CreateWarehouseLocationBody = z.infer<typeof CreateWarehouseLocationBodySchema>;

export const UpdateWarehouseLocationBodySchema = z.strictObject({
  name: text(120).optional(),
  status: WarehouseStatusSchema.optional(),
  expectedVersion,
});
export type UpdateWarehouseLocationBody = z.infer<typeof UpdateWarehouseLocationBodySchema>;

export const ListWarehousesQuerySchema = z.strictObject({
  status: multi(WarehouseStatusSchema),
});
export type ListWarehousesQuery = z.infer<typeof ListWarehousesQuerySchema>;

export const WarehouseLocationViewSchema = z.strictObject({
  id: z.guid(),
  warehouseId: z.guid(),
  code: z.string(),
  name: z.string(),
  kind: WarehouseLocationKindSchema,
  status: WarehouseStatusSchema,
  version: z.number().int(),
});
export type WarehouseLocationView = z.infer<typeof WarehouseLocationViewSchema>;

export const WarehouseViewSchema = z.strictObject({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  address: PrintAddressSchema.nullable(),
  status: WarehouseStatusSchema,
  isDefault: z.boolean(),
  version: z.number().int(),
  locations: z.array(WarehouseLocationViewSchema),
});
export type WarehouseView = z.infer<typeof WarehouseViewSchema>;
