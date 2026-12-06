// Items, categories and dated prices (unit S20): bodies and views of /v1/catalogue, and the read port's row.
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { CurrencySchema } from '../money.js';
import { NonNegativeDecimalString } from '../quotations.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const expectedVersion = z.number().int().min(1);
const money = NonNegativeDecimalString;
const hsCode = z.string().regex(/^[0-9]{4,10}$/);
const boolText = z.enum(['true', 'false']).optional();

export const CATALOG_ITEM_TYPES = ['stock', 'non_stock', 'service'] as const;
export const CatalogItemTypeSchema = z.enum(CATALOG_ITEM_TYPES);
export type CatalogItemType = z.infer<typeof CatalogItemTypeSchema>;
export const CATALOG_ITEM_TRACKINGS = ['none', 'serial', 'batch'] as const;
export const CatalogItemTrackingSchema = z.enum(CATALOG_ITEM_TRACKINGS);
export type CatalogItemTracking = z.infer<typeof CatalogItemTrackingSchema>;
export const CATALOG_STATUSES = ['active', 'retired'] as const;
export const CatalogStatusSchema = z.enum(CATALOG_STATUSES);
export type CatalogStatus = z.infer<typeof CatalogStatusSchema>;

export const CreateCatalogItemBodySchema = z.strictObject({
  code: text(40),
  name: text(200),
  description: text(2000).optional(),
  itemType: CatalogItemTypeSchema,
  tracking: CatalogItemTrackingSchema,
  unitId: z.guid(),
  hsCode: hsCode.optional(),
  categoryId: z.guid().optional(),
  defaultTaxCodeId: z.guid().optional(),
  brand: text(120).optional(),
  model: text(120).optional(),
  warrantyMonths: z.number().int().min(0).max(240).optional(),
  isSold: z.boolean(),
  isPurchased: z.boolean(),
  standardCost: money.optional(),
});
export type CreateCatalogItemBody = z.infer<typeof CreateCatalogItemBodySchema>;

export const UpdateCatalogItemBodySchema = CreateCatalogItemBodySchema.partial().extend({
  description: text(2000).nullable().optional(),
  hsCode: hsCode.nullable().optional(),
  categoryId: z.guid().nullable().optional(),
  defaultTaxCodeId: z.guid().nullable().optional(),
  brand: text(120).nullable().optional(),
  model: text(120).nullable().optional(),
  warrantyMonths: z.number().int().min(0).max(240).nullable().optional(),
  standardCost: money.nullable().optional(),
  expectedVersion,
});
export type UpdateCatalogItemBody = z.infer<typeof UpdateCatalogItemBodySchema>;

export const CatalogVersionBodySchema = z.strictObject({ expectedVersion });
export type CatalogVersionBody = z.infer<typeof CatalogVersionBodySchema>;

export const AddCatalogItemPriceBodySchema = z.strictObject({
  currency: CurrencySchema,
  unitPrice: money,
  effectiveFrom: z.iso.date(),
});
export type AddCatalogItemPriceBody = z.infer<typeof AddCatalogItemPriceBodySchema>;

export const ListCatalogItemsQuerySchema = z.strictObject({
  q: searchParam,
  itemType: multi(CatalogItemTypeSchema),
  categoryId: multi(z.guid()),
  status: multi(CatalogStatusSchema),
  isSold: boolText,
  isPurchased: boolText,
  ...limitOffset(),
});
export type ListCatalogItemsQuery = z.infer<typeof ListCatalogItemsQuerySchema>;

const salePrice = z.strictObject({ currency: CurrencySchema, unitPrice: money }).nullable();

export const CatalogItemPriceSchema = z.strictObject({
  id: z.guid(),
  currency: CurrencySchema,
  unitPrice: money,
  effectiveFrom: z.iso.date(),
  createdAt: z.string(),
});
export type CatalogItemPrice = z.infer<typeof CatalogItemPriceSchema>;

export const CatalogItemListItemSchema = z.strictObject({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  itemType: CatalogItemTypeSchema,
  tracking: CatalogItemTrackingSchema,
  unitId: z.guid(),
  unitCode: z.string(),
  categoryId: z.guid().nullable(),
  categoryName: z.string().nullable(),
  status: CatalogStatusSchema,
  salePrice,
  availableQuantity: z.string().nullable(),
});
export type CatalogItemListItem = z.infer<typeof CatalogItemListItemSchema>;

export const CatalogItemViewSchema = CatalogItemListItemSchema.extend({
  description: z.string().nullable(),
  hsCode: z.string().nullable(),
  defaultTaxCodeId: z.guid().nullable(),
  brand: z.string().nullable(),
  model: z.string().nullable(),
  warrantyMonths: z.number().int().nullable(),
  isSold: z.boolean(),
  isPurchased: z.boolean(),
  standardCost: money.nullable().optional(),
  unitCostNpr: money.nullable().optional(),
  version: z.number().int(),
  retiredAt: z.string().nullable(),
  prices: z.array(CatalogItemPriceSchema),
  can: z.strictObject({
    edit: z.boolean(),
    price: z.boolean(),
    retire: z.boolean(),
    restore: z.boolean(),
  }),
});
export type CatalogItemView = z.infer<typeof CatalogItemViewSchema>;

export const CreateCatalogCategoryBodySchema = z.strictObject({
  code: text(40),
  name: text(200),
  parentId: z.guid().optional(),
});
export type CreateCatalogCategoryBody = z.infer<typeof CreateCatalogCategoryBodySchema>;

export const UpdateCatalogCategoryBodySchema = z.strictObject({
  name: text(200).optional(),
  parentId: z.guid().nullable().optional(),
  status: CatalogStatusSchema.optional(),
  expectedVersion,
});
export type UpdateCatalogCategoryBody = z.infer<typeof UpdateCatalogCategoryBodySchema>;

export const ListCatalogCategoriesQuerySchema = z.strictObject({
  status: multi(CatalogStatusSchema),
});
export type ListCatalogCategoriesQuery = z.infer<typeof ListCatalogCategoriesQuerySchema>;

export const CatalogCategoryViewSchema = z.strictObject({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  parentId: z.guid().nullable(),
  status: CatalogStatusSchema,
  version: z.number().int(),
  itemCount: z.number().int(),
});
export type CatalogCategoryView = z.infer<typeof CatalogCategoryViewSchema>;

export const CatalogItemReadSchema = z.strictObject({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(['goods', 'service']),
  itemType: CatalogItemTypeSchema,
  tracking: CatalogItemTrackingSchema,
  unitId: z.guid(),
  unitCode: z.string(),
  defaultTaxCodeId: z.guid().nullable(),
  hsCode: z.string().nullable(),
  salePrice,
  unitCostNpr: money.nullable(),
  warrantyMonths: z.number().int().nullable(),
  status: CatalogStatusSchema,
});
export type CatalogItemRead = z.infer<typeof CatalogItemReadSchema>;

/** NEW here (section 15): the choices the item form needs that no existing route gives a catalogue editor. */
export const CatalogItemOptionsSchema = z.strictObject({
  units: z.array(z.strictObject({ id: z.guid(), code: z.string() })),
  taxCodes: z.array(z.strictObject({ id: z.guid(), code: z.string(), name: z.string() })),
});
export type CatalogItemOptions = z.infer<typeof CatalogItemOptionsSchema>;
