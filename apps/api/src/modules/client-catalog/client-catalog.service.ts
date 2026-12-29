// Client access items (0984): which catalogue items each client may see in the portal. The organisation
// default is shared by every client; a client with use_custom_items = true uses its own list. The tables start
// empty, so nothing is visible to any client until staff pick items.
import type {
  ClientCatalogItem,
  ClientCatalogQuery,
  ClientCatalogResponse,
  UpdateClientCatalogBody,
} from '@bos/contracts';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { principal, type Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import type { SellableCatalogItem } from './catalog-items';
import { CLIENT_CATALOG_STORE, type ClientCatalogStore } from './client-catalog.store';

export interface ClientCatalogCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

@Injectable()
export class ClientCatalogCaller {
  current(): ClientCatalogCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}

const toItem = (item: SellableCatalogItem): ClientCatalogItem => ({
  id: item.id,
  code: item.code,
  name: item.name,
  categoryName: item.categoryName,
  unitName: item.unitName,
  unitPrice: item.unitPrice,
});

@Injectable()
export class ClientCatalogService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLIENT_CATALOG_STORE) private readonly store: ClientCatalogStore,
    private readonly caller: ClientCatalogCaller,
    private readonly audit: AuditService,
  ) {}

  get(query: ClientCatalogQuery): Promise<ClientCatalogResponse> {
    const { scope, actor } = this.caller.current();
    const customerId = query.customerId ?? null;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [items, config] = await Promise.all([
          this.store.listItems(tx, scope),
          this.store.loadConfig(tx, scope, customerId),
        ]);
        return this.split(items, config.itemIds, config.useCustomItems);
      },
      READ_ONLY,
    );
  }

  update(body: UpdateClientCatalogBody): Promise<ClientCatalogResponse> {
    const { scope, actor } = this.caller.current();
    const customerId = body.customerId ?? null;
    const itemIds = [...new Set(body.itemIds)];
    const now = new Date();
    return withTx(this.db, scope, actor, async (tx) => {
      const items = await this.store.listItems(tx, scope);
      const allowed = new Set(items.map((item) => item.id));
      if (itemIds.some((id) => !allowed.has(id))) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'One or more items are not active sellable catalogue items',
        });
      }
      if (customerId !== null && !(await this.store.customerExists(tx, scope, customerId))) {
        throw new NotFoundException({ code: 'not_found', message: 'Customer not found' });
      }
      if (customerId === null) {
        await this.store.saveOrgDefault(tx, scope, actor.id, itemIds, now);
      } else {
        await this.store.saveCustomerOverride(
          tx,
          scope,
          actor.id,
          customerId,
          body.useCustomItems ?? false,
          itemIds,
          now,
        );
      }
      await this.audit.record(tx, {
        action: 'client_catalog.updated',
        entityType: 'client_catalog',
        entityId: customerId ?? scope.tenantId,
        after: {
          customerId,
          useCustomItems: customerId === null ? false : (body.useCustomItems ?? false),
          itemIds,
        },
      });
      const config = await this.store.loadConfig(tx, scope, customerId);
      return this.split(items, config.itemIds, config.useCustomItems);
    });
  }

  private split(
    items: readonly SellableCatalogItem[],
    itemIds: readonly string[],
    useCustomItems: boolean,
  ): ClientCatalogResponse {
    const selected = new Set(itemIds);
    return {
      mode: useCustomItems ? 'custom' : 'org_default',
      useCustomItems,
      available: items.filter((item) => !selected.has(item.id)).map(toItem),
      visible: items.filter((item) => selected.has(item.id)).map(toItem),
    };
  }
}
