// Client access items (0984): the catalogue items each client may see in the portal. The organisation default
// list is shared by every client; a client may instead use its own list. Nothing is visible until staff pick
// items (the tables start empty). Every write replaces the list atomically.
import { z } from 'zod';

import { NonNegativeDecimalString } from './quotations.js';

/** The visible catalogue item shown in Settings > Client access items. */
export const ClientCatalogItemSchema = z.strictObject({
  id: z.guid(),
  code: z.string().min(1).max(40),
  name: z.string().min(1).max(200),
  categoryName: z.string().nullable(),
  unitName: z.string().min(1),
  unitPrice: NonNegativeDecimalString.nullable(),
});
export type ClientCatalogItem = z.infer<typeof ClientCatalogItemSchema>;

export const ClientCatalogModeSchema = z.enum(['org_default', 'custom']);
export type ClientCatalogMode = z.infer<typeof ClientCatalogModeSchema>;

/** `GET /v1/settings/client-catalog`: every active sellable item, split by what the selected scope shows. */
export const ClientCatalogResponseSchema = z.strictObject({
  mode: ClientCatalogModeSchema,
  useCustomItems: z.boolean(),
  available: z.array(ClientCatalogItemSchema),
  visible: z.array(ClientCatalogItemSchema),
});
export type ClientCatalogResponse = z.infer<typeof ClientCatalogResponseSchema>;

export const ClientCatalogQuerySchema = z.strictObject({
  customerId: z.guid().optional(),
});
export type ClientCatalogQuery = z.infer<typeof ClientCatalogQuerySchema>;

/** `PUT /v1/settings/client-catalog`: without customerId (or with null) replaces the organisation default. */
export const UpdateClientCatalogBodySchema = z.strictObject({
  customerId: z.guid().nullable().optional(),
  useCustomItems: z.boolean().optional(),
  itemIds: z.array(z.guid()).max(10000),
});
export type UpdateClientCatalogBody = z.infer<typeof UpdateClientCatalogBodySchema>;
