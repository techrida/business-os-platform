// Items and their dated prices (P7 S20), and the catalogue read port other lanes use. Tenant-wide: every read and
// lock filters tenant_id, inside withTx or the caller's transaction (R-07).
import type {
  AddCatalogItemPriceBody,
  CatalogItemListItem,
  CatalogItemOptions,
  CatalogItemRead,
  CatalogItemView,
  CatalogVersionBody,
  CreateCatalogItemBody,
  Currency,
  ListCatalogItemsQuery,
  UpdateCatalogItemBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import {
  STOCK_AVAILABILITY_PORT,
  type StockAvailabilityPort,
} from '../inventory/ports/stock-availability.port';
import { CatalogueCaller } from './catalogue.caller';
import type {
  CatalogItemSearch,
  CatalogueReadPort,
  CatalogueTxReader,
} from './catalogue-read.port';

@Injectable()
export class CatalogueItemsService implements CatalogueReadPort {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: CatalogueCaller,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    @Inject(STOCK_AVAILABILITY_PORT) private readonly availability: StockAvailabilityPort,
  ) {}

  list(_query: ListCatalogItemsQuery): Promise<{ rows: CatalogItemListItem[]; total: number }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<CatalogItemView> {
    throw new Error('not implemented');
  }

  create(_body: CreateCatalogItemBody, _key: string): Promise<CatalogItemView> {
    throw new Error('not implemented');
  }

  update(_id: string, _body: UpdateCatalogItemBody, _key: string): Promise<CatalogItemView> {
    throw new Error('not implemented');
  }

  retire(_id: string, _body: CatalogVersionBody, _key: string): Promise<CatalogItemView> {
    throw new Error('not implemented');
  }

  restore(_id: string, _body: CatalogVersionBody, _key: string): Promise<CatalogItemView> {
    throw new Error('not implemented');
  }

  addPrice(_id: string, _body: AddCatalogItemPriceBody, _key: string): Promise<CatalogItemView> {
    throw new Error('not implemented');
  }

  itemOptions(): Promise<CatalogItemOptions> {
    throw new Error('not implemented');
  }

  getItem(_scope: TxScope, _itemId: string, _currency?: Currency): Promise<CatalogItemRead | null> {
    throw new Error('not implemented');
  }

  getItems(
    _scope: TxScope,
    _itemIds: readonly string[],
    _currency?: Currency,
  ): Promise<CatalogItemRead[]> {
    throw new Error('not implemented');
  }

  searchItems(
    _scope: TxScope,
    _search: CatalogItemSearch,
  ): Promise<{ rows: CatalogItemRead[]; total: number }> {
    throw new Error('not implemented');
  }

  readInTx(_tx: DbTransaction, _scope: TxScope): CatalogueTxReader {
    throw new Error('not implemented');
  }
}
