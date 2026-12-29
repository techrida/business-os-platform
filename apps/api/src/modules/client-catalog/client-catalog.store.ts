// Reads and writes of the client access items tables (0984). Every query runs on the caller's transaction and
// names tenant_id in its where() (RLS is the outer guard; the filter keeps the rule local too).
import { clientCatalogItems, clientCatalogSettings, customers } from '@bos/db';
import { and, eq, isNull } from 'drizzle-orm';
import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { loadSellableCatalog, type SellableCatalogItem } from './catalog-items';

export interface ClientCatalogConfig {
  useCustomItems: boolean;
  itemIds: string[];
}

export interface ClientCatalogStore {
  listItems(tx: DbTransaction, scope: TxScope): Promise<SellableCatalogItem[]>;
  /** The list in use for `customerId` (null = organisation default): custom when switched on, else org default. */
  loadConfig(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string | null,
  ): Promise<ClientCatalogConfig>;
  customerExists(tx: DbTransaction, scope: TxScope, customerId: string): Promise<boolean>;
  saveOrgDefault(
    tx: DbTransaction,
    scope: TxScope,
    actorId: string,
    itemIds: readonly string[],
    now: Date,
  ): Promise<void>;
  saveCustomerOverride(
    tx: DbTransaction,
    scope: TxScope,
    actorId: string,
    customerId: string,
    useCustomItems: boolean,
    itemIds: readonly string[],
    now: Date,
  ): Promise<void>;
}

export const CLIENT_CATALOG_STORE = Symbol('CLIENT_CATALOG_STORE');

@Injectable()
export class DrizzleClientCatalogStore implements ClientCatalogStore {
  listItems(tx: DbTransaction, scope: TxScope): Promise<SellableCatalogItem[]> {
    return loadSellableCatalog(tx, scope);
  }

  async loadConfig(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string | null,
  ): Promise<ClientCatalogConfig> {
    if (customerId === null) {
      return { useCustomItems: false, itemIds: await this.orgDefaultIds(tx, scope) };
    }
    const [settings] = await tx
      .select({ useCustomItems: clientCatalogSettings.useCustomItems })
      .from(clientCatalogSettings)
      .where(
        and(
          eq(clientCatalogSettings.tenantId, scope.tenantId),
          eq(clientCatalogSettings.customerId, customerId),
        ),
      )
      .limit(1);
    const useCustomItems = settings?.useCustomItems ?? false;
    if (!useCustomItems) {
      return { useCustomItems: false, itemIds: await this.orgDefaultIds(tx, scope) };
    }
    const rows = await tx
      .select({ catalogItemId: clientCatalogItems.catalogItemId })
      .from(clientCatalogItems)
      .where(
        and(
          eq(clientCatalogItems.tenantId, scope.tenantId),
          eq(clientCatalogItems.customerId, customerId),
        ),
      );
    return { useCustomItems: true, itemIds: rows.map((row) => row.catalogItemId) };
  }

  async customerExists(tx: DbTransaction, scope: TxScope, customerId: string): Promise<boolean> {
    const [row] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.tenantId, scope.tenantId), eq(customers.id, customerId)))
      .limit(1);
    return row !== undefined;
  }

  async saveOrgDefault(
    tx: DbTransaction,
    scope: TxScope,
    actorId: string,
    itemIds: readonly string[],
    now: Date,
  ): Promise<void> {
    await this.replaceItems(tx, scope, null, actorId, itemIds, now);
  }

  async saveCustomerOverride(
    tx: DbTransaction,
    scope: TxScope,
    actorId: string,
    customerId: string,
    useCustomItems: boolean,
    itemIds: readonly string[],
    now: Date,
  ): Promise<void> {
    await tx
      .insert(clientCatalogSettings)
      .values({
        tenantId: scope.tenantId,
        customerId,
        useCustomItems,
        updatedAt: now,
        updatedBy: actorId,
      })
      .onConflictDoUpdate({
        target: [clientCatalogSettings.tenantId, clientCatalogSettings.customerId],
        set: { useCustomItems, updatedAt: now, updatedBy: actorId },
      });
    await this.replaceItems(tx, scope, customerId, actorId, itemIds, now);
  }

  private async orgDefaultIds(tx: DbTransaction, scope: TxScope): Promise<string[]> {
    const rows = await tx
      .select({ catalogItemId: clientCatalogItems.catalogItemId })
      .from(clientCatalogItems)
      .where(
        and(eq(clientCatalogItems.tenantId, scope.tenantId), isNull(clientCatalogItems.customerId)),
      );
    return rows.map((row) => row.catalogItemId);
  }

  private async replaceItems(
    tx: DbTransaction,
    scope: TxScope,
    customerId: string | null,
    actorId: string,
    itemIds: readonly string[],
    now: Date,
  ): Promise<void> {
    await tx
      .delete(clientCatalogItems)
      .where(
        customerId === null
          ? and(
              eq(clientCatalogItems.tenantId, scope.tenantId),
              isNull(clientCatalogItems.customerId),
            )
          : and(
              eq(clientCatalogItems.tenantId, scope.tenantId),
              eq(clientCatalogItems.customerId, customerId),
            ),
      );
    if (itemIds.length === 0) return;
    await tx.insert(clientCatalogItems).values(
      itemIds.map((catalogItemId) => ({
        tenantId: scope.tenantId,
        customerId,
        catalogItemId,
        createdAt: now,
        createdBy: actorId,
      })),
    );
  }
}
