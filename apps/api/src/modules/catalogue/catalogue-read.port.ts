// The catalogue read port (P7 S20): other lanes read items without importing the catalogue services.
import type { CatalogItemRead } from '@bos/contracts';

import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';

export const CATALOGUE_READ_PORT = Symbol('CATALOGUE_READ_PORT');

export interface CatalogItemSearch {
  q?: string;
  /** The currency the caller prices in. `salePrice` is the price in force today in this currency, or null. Default 'NPR'. */
  currency?: 'NPR' | 'INR' | 'USD';
  status?: 'active' | 'retired';
  isSold?: boolean;
  isPurchased?: boolean;
  limit: number;
  offset: number;
}

/** The three reads of CatalogueReadPort inside a transaction the caller already holds (R-07). */
export interface CatalogueTxReader {
  getItem(itemId: string, currency?: 'NPR' | 'INR' | 'USD'): Promise<CatalogItemRead | null>;
  getItems(
    itemIds: readonly string[],
    currency?: 'NPR' | 'INR' | 'USD',
  ): Promise<CatalogItemRead[]>;
  searchItems(search: CatalogItemSearch): Promise<{ rows: CatalogItemRead[]; total: number }>;
}

export interface CatalogueReadPort {
  /** Null for an unknown id. Tenant-scoped: the item table has no organization. */
  getItem(
    scope: TxScope,
    itemId: string,
    currency?: 'NPR' | 'INR' | 'USD',
  ): Promise<CatalogItemRead | null>;
  getItems(
    scope: TxScope,
    itemIds: readonly string[],
    currency?: 'NPR' | 'INR' | 'USD',
  ): Promise<CatalogItemRead[]>;
  /** Paged search through the shared `searchPage` helper (`apps/api/src/platform/list/search-page.ts:42`). */
  searchItems(
    scope: TxScope,
    search: CatalogItemSearch,
  ): Promise<{ rows: CatalogItemRead[]; total: number }>;
  /**
   * The same reads with the caller's transaction. `catalog_items` has the tenant row rule: a caller that already
   * holds a transaction reads through it, and every read still filters `tenant_id = scope.tenantId`.
   */
  readInTx(tx: DbTransaction, scope: TxScope): CatalogueTxReader;
}
