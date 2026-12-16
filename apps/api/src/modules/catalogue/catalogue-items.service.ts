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
import {
  catalogCategories,
  catalogItemPrices,
  catalogItems,
  salesUnits,
  stockItemCosts,
  taxCodes,
} from '@bos/db';
import { Dec, roundMoney } from '@bos/money-rules';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import { searchPage, type Reader } from '../../platform/list/search-page';
import {
  STOCK_AVAILABILITY_PORT,
  type StockAvailabilityPort,
} from '../inventory/ports/stock-availability.port';
import { listTaxCodesEffectiveOn } from '../quotations/pricing/tax-codes.resolver';
import { kathmanduDay } from '../quotations/reference/reference.types';
import { CatalogueCaller } from './catalogue.caller';
import {
  checkItemShape,
  ITEM_AUDIT_ENTITY,
  itemAuditImage,
  kindOf,
  priceInForce,
  type ItemRow,
} from './catalogue.rules';
import type {
  CatalogItemSearch,
  CatalogueReadPort,
  CatalogueTxReader,
} from './catalogue-read.port';

type PriceRow = typeof catalogItemPrices.$inferSelect;
type ItemChange = 'created' | 'updated' | 'retired' | 'restored' | 'price_added';

interface JoinedRow {
  item: ItemRow;
  unitCode: string;
  categoryName: string | null;
}

const itemNotFound = () => new NotFoundException({ code: 'not_found', message: 'Item not found' });
const invalidTransition = (message: string) =>
  new ConflictException({ code: 'invalid_transition', message });

const UNIQUE_MESSAGES: Record<string, string> = {
  catalog_items_tenant_code_unique: 'An item with this code already exists',
  catalog_item_prices_tenant_item_currency_from_unique:
    'A price in this currency already starts on that date',
};

/** A used code or price date is a 409; S22's stock guard is item_in_use. The transaction is already rolled back. */
function mapErrors(error: unknown): unknown {
  const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
  const message = pg?.constraint === undefined ? undefined : UNIQUE_MESSAGES[pg.constraint];
  if (pg?.code === '23505' && message !== undefined)
    return new ConflictException({ code: 'conflict', message });
  if (pg?.constraint === 'catalog_items_stock_guard')
    return new ConflictException({
      code: 'item_in_use',
      message: 'This item has stock movements, so its type, tracking and unit cannot change',
    });
  return error;
}

/** Setting or clearing a standard cost needs the grant that shows it (S20 section 15). */
function assertMaySetCost(
  principal: Principal,
  body: { standardCost?: string | null | undefined },
): void {
  if (body.standardCost !== undefined && !can(principal, 'inventory.cost.read').allowed)
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Your roles do not include item costs',
      reason: 'no_permission',
    });
}

function priceView(row: PriceRow): CatalogItemView['prices'][number] {
  return {
    id: row.id,
    currency: row.currency as Currency,
    unitPrice: row.unitPrice,
    effectiveFrom: row.effectiveFrom,
    createdAt: row.createdAt.toISOString(),
  };
}

/** NPR cost of one unit: the stock pool's average for stock items, the standard cost for the rest. */
const unitCostOf = (item: ItemRow, unitCost: string | null): string | null =>
  item.itemType === 'stock' ? unitCost : item.standardCost;

type FullItemView = CatalogItemView & { standardCost: string | null; unitCostNpr: string | null };

/** Cuts a full view to the caller's grants: the cost needs inventory.cost.read, each action its write grant. */
function forCaller(view: FullItemView, principal: Principal): CatalogItemView {
  const { standardCost, unitCostNpr, can: allowed, ...rest } = view;
  const write = can(principal, 'catalogue.write').allowed;
  const priceWrite = can(principal, 'catalogue.price.write').allowed;
  return {
    ...rest,
    ...(can(principal, 'inventory.cost.read').allowed ? { standardCost, unitCostNpr } : {}),
    can: {
      edit: write && allowed.edit,
      price: priceWrite && allowed.price,
      retire: write && allowed.retire,
      restore: write && allowed.restore,
    },
  };
}

@Injectable()
export class CatalogueItemsService implements CatalogueReadPort {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: CatalogueCaller,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    @Inject(STOCK_AVAILABILITY_PORT) private readonly availability: StockAvailabilityPort,
  ) {}

  list(query: ListCatalogItemsQuery): Promise<{ rows: CatalogItemListItem[]; total: number }> {
    const { scope, actor } = this.caller.current();
    const t = catalogItems;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const filters: (SQL | undefined)[] = [eq(t.tenantId, scope.tenantId)];
        if (query.itemType?.length) filters.push(inArray(t.itemType, query.itemType));
        if (query.categoryId?.length) filters.push(inArray(t.categoryId, query.categoryId));
        if (query.status?.length) filters.push(inArray(t.status, query.status));
        if (query.isSold !== undefined) filters.push(eq(t.isSold, query.isSold === 'true'));
        if (query.isPurchased !== undefined)
          filters.push(eq(t.isPurchased, query.isPurchased === 'true'));
        const { rows, total } = await this.page(tx, scope.tenantId, {
          q: query.q,
          columns: [t.code, t.name, t.brand, t.model],
          where: and(...filters),
          limit: query.limit,
          offset: query.offset,
        });
        const prices = await this.pricesOf(
          tx,
          scope.tenantId,
          rows.map((r) => r.item.id),
        );
        const available = await this.availableOf(tx, scope, rows);
        return {
          rows: rows.map((row) => this.toListItem(row, prices, available)),
          total,
        };
      },
      READ_ONLY,
    );
  }

  get(id: string): Promise<CatalogItemView> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => forCaller(await this.fullViewOf(tx, scope, id), principal),
      READ_ONLY,
    );
  }

  async create(body: CreateCatalogItemBody, key: string): Promise<CatalogItemView> {
    const { principal } = this.caller.current();
    assertMaySetCost(principal, body);
    try {
      return await this.command(
        'catalogue.item.create',
        key,
        null,
        body,
        201,
        async (tx, scope, actor) => {
          const item = await this.createInTx(tx, scope, actor, body, null);
          return item.id;
        },
      );
    } catch (error) {
      throw mapErrors(error);
    }
  }

  /** Creates an item (and its first price) inside the caller's transaction (S38). */
  async createInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    body: CreateCatalogItemBody,
    initialPrice: { currency: Currency; unitPrice: string; effectiveFrom: string } | null,
  ): Promise<{ id: string; code: string }> {
    try {
      const shape = checkItemShape({
        itemType: body.itemType,
        tracking: body.tracking,
        hsCode: body.hsCode ?? null,
        categoryId: body.categoryId ?? null,
        standardCost: body.standardCost ?? null,
      });
      if (shape !== null)
        throw new UnprocessableEntityException({ code: 'validation_failed', message: shape });
      await this.checkRefs(tx, scope.tenantId, body);
      const [row] = await tx
        .insert(catalogItems)
        .values({
          tenantId: scope.tenantId,
          code: body.code,
          name: body.name,
          description: body.description ?? null,
          itemType: body.itemType,
          tracking: body.tracking,
          unitId: body.unitId,
          hsCode: body.hsCode ?? null,
          categoryId: body.categoryId ?? null,
          defaultTaxCodeId: body.defaultTaxCodeId ?? null,
          brand: body.brand ?? null,
          model: body.model ?? null,
          warrantyMonths: body.warrantyMonths ?? null,
          isSold: body.isSold,
          isPurchased: body.isPurchased,
          standardCost: body.standardCost ?? null,
        })
        .returning();
      if (initialPrice) {
        await tx.insert(catalogItemPrices).values({
          tenantId: scope.tenantId,
          itemId: row!.id,
          currency: initialPrice.currency,
          unitPrice: initialPrice.unitPrice,
          effectiveFrom: initialPrice.effectiveFrom,
          createdBy: actor.id,
        });
        await this.audit.record(tx, {
          action: 'catalogue.item.price_added',
          entityType: ITEM_AUDIT_ENTITY,
          entityId: row!.id,
          after: initialPrice,
        });
      }
      await this.audit.record(tx, {
        action: 'catalogue.item.created',
        entityType: ITEM_AUDIT_ENTITY,
        entityId: row!.id,
        after: itemAuditImage(row!),
      });
      await this.publish(tx, row!, 'created');
      return { id: row!.id, code: row!.code };
    } catch (error) {
      throw mapErrors(error);
    }
  }

  async update(id: string, body: UpdateCatalogItemBody, key: string): Promise<CatalogItemView> {
    const { principal } = this.caller.current();
    assertMaySetCost(principal, body);
    try {
      return await this.command('catalogue.item.update', key, id, body, 200, async (tx, scope) => {
        const before = await this.lock(tx, scope, id);
        if (before.status === 'retired') throw invalidTransition('This item is retired');
        const { expectedVersion, ...changes } = body;
        const set = Object.fromEntries(
          Object.entries(changes).filter(([, value]) => value !== undefined),
        ) as Partial<typeof catalogItems.$inferInsert>;
        const shape = checkItemShape({ ...before, ...set } as ItemRow);
        if (shape !== null)
          throw new UnprocessableEntityException({ code: 'validation_failed', message: shape });
        // An item may keep a category retired since; only a move into one is refused.
        const moved =
          typeof changes.categoryId === 'string' &&
          changes.categoryId.toLowerCase() !== before.categoryId;
        await this.checkRefs(tx, scope.tenantId, {
          ...changes,
          categoryId: moved ? changes.categoryId : undefined,
        });
        const row = await updateVersioned(tx, catalogItems, id, expectedVersion, {
          ...set,
          updatedAt: new Date(),
        });
        await this.audit.record(tx, {
          action: 'catalogue.item.updated',
          entityType: ITEM_AUDIT_ENTITY,
          entityId: id,
          before: itemAuditImage(before),
          after: itemAuditImage(row),
        });
        await this.publish(tx, row, 'updated');
        return id;
      });
    } catch (error) {
      throw mapErrors(error);
    }
  }

  retire(id: string, body: CatalogVersionBody, key: string): Promise<CatalogItemView> {
    return this.setStatus(id, body, key, 'retired');
  }

  restore(id: string, body: CatalogVersionBody, key: string): Promise<CatalogItemView> {
    return this.setStatus(id, body, key, 'active');
  }

  async addPrice(id: string, body: AddCatalogItemPriceBody, key: string): Promise<CatalogItemView> {
    const { principal } = this.caller.current();
    try {
      return await this.command(
        'catalogue.item.add_price',
        key,
        id,
        body,
        201,
        async (tx, scope) => {
          const item = await this.lock(tx, scope, id);
          if (item.status === 'retired') throw invalidTransition('This item is retired');
          await tx.insert(catalogItemPrices).values({
            tenantId: scope.tenantId,
            itemId: id,
            currency: body.currency,
            unitPrice: body.unitPrice,
            effectiveFrom: body.effectiveFrom,
            createdBy: principal.userId,
          });
          await this.audit.record(tx, {
            action: 'catalogue.item.price_added',
            entityType: ITEM_AUDIT_ENTITY,
            entityId: id,
            after: {
              currency: body.currency,
              unitPrice: body.unitPrice,
              effectiveFrom: body.effectiveFrom,
            },
          });
          await this.publish(tx, item, 'price_added');
          return id;
        },
      );
    } catch (error) {
      throw mapErrors(error);
    }
  }

  itemOptions(): Promise<CatalogItemOptions> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const units = await tx
          .select({ id: salesUnits.id, code: salesUnits.code })
          .from(salesUnits)
          .where(eq(salesUnits.tenantId, scope.tenantId))
          .orderBy(asc(sql`lower(${salesUnits.code})`));
        const codes = await listTaxCodesEffectiveOn(tx, scope.tenantId, kathmanduDay(new Date()));
        return {
          units,
          taxCodes: codes.map((c) => ({ id: c.id, code: c.code, name: c.name })),
        };
      },
      READ_ONLY,
    );
  }

  getItem(scope: TxScope, itemId: string, currency?: Currency): Promise<CatalogItemRead | null> {
    return this.readPort(scope, (reader) => reader.getItem(itemId, currency));
  }

  getItems(
    scope: TxScope,
    itemIds: readonly string[],
    currency?: Currency,
  ): Promise<CatalogItemRead[]> {
    return this.readPort(scope, (reader) => reader.getItems(itemIds, currency));
  }

  searchItems(
    scope: TxScope,
    search: CatalogItemSearch,
  ): Promise<{ rows: CatalogItemRead[]; total: number }> {
    return this.readPort(scope, (reader) => reader.searchItems(search));
  }

  /** The port's reads on the caller's transaction, each filtered to `scope.tenantId`. Opens no transaction. */
  readInTx(tx: DbTransaction, scope: TxScope): CatalogueTxReader {
    const reads = async (
      where: SQL,
      currency: Currency | undefined,
    ): Promise<CatalogItemRead[]> => {
      const rows = await this.baseSelect(tx, scope.tenantId, where);
      return this.toReads(tx, scope, rows, currency);
    };
    return {
      getItem: async (itemId, currency) =>
        (await reads(eq(catalogItems.id, itemId), currency))[0] ?? null,
      getItems: async (itemIds, currency) =>
        itemIds.length === 0 ? [] : reads(inArray(catalogItems.id, [...itemIds]), currency),
      searchItems: async (search) => {
        const t = catalogItems;
        const { rows, total } = await this.page(tx, scope.tenantId, {
          q: search.q,
          columns: [t.code, t.name],
          where: and(
            eq(t.tenantId, scope.tenantId),
            search.status === undefined ? undefined : eq(t.status, search.status),
            search.isSold === undefined ? undefined : eq(t.isSold, search.isSold),
            search.isPurchased === undefined ? undefined : eq(t.isPurchased, search.isPurchased),
          ),
          limit: search.limit,
          offset: search.offset,
        });
        return { rows: await this.toReads(tx, scope, rows, search.currency), total };
      },
    };
  }

  // -------------------------------------------------------------------------------------------

  private async setStatus(
    id: string,
    body: CatalogVersionBody,
    key: string,
    status: 'active' | 'retired',
  ): Promise<CatalogItemView> {
    const retiring = status === 'retired';
    try {
      return await this.command(
        retiring ? 'catalogue.item.retire' : 'catalogue.item.restore',
        key,
        id,
        body,
        200,
        async (tx, scope) => {
          const before = await this.lock(tx, scope, id);
          if (before.status === status)
            throw invalidTransition(
              retiring ? 'This item is already retired' : 'This item is already active',
            );
          const row = await updateVersioned(tx, catalogItems, id, body.expectedVersion, {
            status,
            retiredAt: retiring ? new Date() : null,
            updatedAt: new Date(),
          });
          await this.audit.record(tx, {
            action: retiring ? 'catalogue.item.retired' : 'catalogue.item.restored',
            entityType: ITEM_AUDIT_ENTITY,
            entityId: id,
            before: itemAuditImage(before),
            after: itemAuditImage(row),
          });
          await this.publish(tx, row, retiring ? 'retired' : 'restored');
          return id;
        },
      );
    } catch (error) {
      throw mapErrors(error);
    }
  }

  /**
   * One write: transaction and the Idempotency-Key replay keyed to the row. The route's @Can decides access. The
   * replay record holds the full view as the write left it; each answer, first or replayed, is cut to the grants the
   * caller holds in this request, so a replay never shows a cost the caller may no longer see.
   */
  private command(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<string>,
  ): Promise<CatalogItemView> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({
          status,
          response: await this.fullViewOf(tx, scope, await work(tx, scope, actor)),
        }),
      );
      return forCaller(done.response, principal);
    });
  }

  private async lock(tx: DbTransaction, scope: TxScope, id: string): Promise<ItemRow> {
    const [row] = await tx
      .select()
      .from(catalogItems)
      .where(and(eq(catalogItems.tenantId, scope.tenantId), eq(catalogItems.id, id)))
      .for('update');
    if (!row) throw itemNotFound();
    return row;
  }

  /**
   * A scope-only port read in its own READ_ONLY transaction. Other lanes and the worker call the port with no
   * catalogue request, so the transaction is labelled with a system actor, never the request caller.
   */
  private readPort<T>(scope: TxScope, fn: (reader: CatalogueTxReader) => Promise<T>): Promise<T> {
    return withTx(
      this.db,
      scope,
      systemActor('catalogue.read_port'),
      (tx) => fn(this.readInTx(tx, scope)),
      READ_ONLY,
    );
  }

  private async toReads(
    tx: DbTransaction,
    scope: TxScope,
    rows: readonly JoinedRow[],
    currency: Currency | undefined,
  ): Promise<CatalogItemRead[]> {
    const prices = await this.pricesOf(
      tx,
      scope.tenantId,
      rows.map((r) => r.item.id),
    );
    const costs = await this.unitCosts(
      tx,
      scope,
      rows.filter((r) => r.item.itemType === 'stock').map((r) => r.item.id),
    );
    const day = kathmanduDay(new Date());
    return rows.map(({ item, unitCode }) => ({
      id: item.id,
      code: item.code,
      name: item.name,
      kind: kindOf(item.itemType),
      itemType: item.itemType,
      tracking: item.tracking,
      unitId: item.unitId,
      unitCode,
      defaultTaxCodeId: item.defaultTaxCodeId,
      hsCode: item.hsCode,
      salePrice: priceInForce(
        prices.filter((p) => p.itemId === item.id),
        currency ?? 'NPR',
        day,
      ),
      unitCostNpr: unitCostOf(item, costs.get(item.id) ?? null),
      warrantyMonths: item.warrantyMonths,
      status: item.status,
    }));
  }

  /** Items with their unit code and category name, always filtered to `tenantId` and `where`. */
  private baseSelect(reader: Reader, tenantId: string, where: SQL | undefined) {
    return reader
      .select({
        item: catalogItems,
        unitCode: salesUnits.code,
        categoryName: catalogCategories.name,
      })
      .from(catalogItems)
      .innerJoin(
        salesUnits,
        and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
      )
      .leftJoin(
        catalogCategories,
        and(
          eq(catalogCategories.tenantId, catalogItems.tenantId),
          eq(catalogCategories.id, catalogItems.categoryId),
        ),
      )
      .where(and(eq(catalogItems.tenantId, tenantId), where));
  }

  /** One page of joined rows through the shared search helper, always on the transaction (R-07). */
  private page(
    tx: DbTransaction,
    tenantId: string,
    o: {
      q: string | undefined;
      columns: Parameters<typeof searchPage>[1]['columns'];
      where: SQL | undefined;
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: JoinedRow[]; total: number }> {
    return searchPage<JoinedRow>(tx, {
      ...o,
      orderBy: [asc(sql`lower(${catalogItems.code})`), asc(catalogItems.id)],
      rows: (reader, p) =>
        this.baseSelect(reader, tenantId, p.where)
          .orderBy(...p.orderBy)
          .limit(p.limit)
          .offset(p.offset),
      count: (reader, where) =>
        reader.$count(catalogItems, and(eq(catalogItems.tenantId, tenantId), where)),
    });
  }

  private async pricesOf(
    reader: Reader,
    tenantId: string,
    itemIds: readonly string[],
  ): Promise<PriceRow[]> {
    if (itemIds.length === 0) return [];
    return reader
      .select()
      .from(catalogItemPrices)
      .where(
        and(
          eq(catalogItemPrices.tenantId, tenantId),
          inArray(catalogItemPrices.itemId, [...itemIds]),
        ),
      )
      .orderBy(desc(catalogItemPrices.effectiveFrom), desc(catalogItemPrices.createdAt));
  }

  /** Available quantity by item id, for the stock items among `rows`. */
  private async availableOf(
    tx: DbTransaction,
    scope: TxScope,
    rows: readonly JoinedRow[],
  ): Promise<Map<string, string>> {
    const stockIds = rows.filter((r) => r.item.itemType === 'stock').map((r) => r.item.id);
    if (stockIds.length === 0) return new Map();
    const found = await this.availability.forItems(scope, stockIds, undefined, tx);
    return new Map(found.map((a) => [a.itemId, a.available]));
  }

  private async fullViewOf(tx: DbTransaction, scope: TxScope, id: string): Promise<FullItemView> {
    const [row] = await this.baseSelect(tx, scope.tenantId, eq(catalogItems.id, id));
    if (!row) throw itemNotFound();
    const prices = await this.pricesOf(tx, scope.tenantId, [id]);
    const available = await this.availableOf(tx, scope, [row]);
    const costs = await this.unitCosts(tx, scope, row.item.itemType === 'stock' ? [id] : []);
    return this.toFullView(row, prices, available, costs.get(id) ?? null);
  }

  /** Average NPR cost of one unit per stock item, from its entity's cost pool; items with no stock are left out. */
  private async unitCosts(
    reader: Reader,
    scope: TxScope,
    itemIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (itemIds.length === 0) return new Map();
    const pools = await reader
      .select({
        itemId: stockItemCosts.itemId,
        quantity: stockItemCosts.quantity,
        valueNpr: stockItemCosts.valueNpr,
      })
      .from(stockItemCosts)
      .where(
        and(
          eq(stockItemCosts.tenantId, scope.tenantId),
          eq(stockItemCosts.organizationId, scope.organizationId),
          inArray(stockItemCosts.itemId, [...itemIds]),
        ),
      );
    const costs = new Map<string, string>();
    for (const pool of pools) {
      const quantity = new Dec(pool.quantity);
      if (quantity.gt(0)) {
        costs.set(pool.itemId, roundMoney(new Dec(pool.valueNpr).div(quantity)).toFixed(2));
      }
    }
    return costs;
  }

  private toListItem(
    row: JoinedRow,
    prices: readonly PriceRow[],
    available: ReadonlyMap<string, string>,
  ): CatalogItemListItem {
    const { item } = row;
    const own = prices.filter((p) => p.itemId === item.id);
    return {
      id: item.id,
      code: item.code,
      name: item.name,
      itemType: item.itemType,
      tracking: item.tracking,
      unitId: item.unitId,
      unitCode: row.unitCode,
      categoryId: item.categoryId,
      categoryName: row.categoryName,
      status: item.status,
      salePrice: priceInForce(own, 'NPR', kathmanduDay(new Date())),
      availableQuantity: item.itemType === 'stock' ? (available.get(item.id) ?? '0.0000') : null,
    };
  }

  /** The view with the cost and the actions the item's status allows, before any grant is applied. */
  private toFullView(
    row: JoinedRow,
    prices: readonly PriceRow[],
    available: ReadonlyMap<string, string>,
    unitCost: string | null,
  ): FullItemView {
    const { item } = row;
    const active = item.status === 'active';
    return {
      ...this.toListItem(row, prices, available),
      description: item.description,
      hsCode: item.hsCode,
      defaultTaxCodeId: item.defaultTaxCodeId,
      brand: item.brand,
      model: item.model,
      warrantyMonths: item.warrantyMonths,
      isSold: item.isSold,
      isPurchased: item.isPurchased,
      standardCost: item.standardCost,
      unitCostNpr: unitCostOf(item, unitCost),
      version: item.version,
      retiredAt: item.retiredAt === null ? null : item.retiredAt.toISOString(),
      prices: prices.filter((p) => p.itemId === item.id).map(priceView),
      can: { edit: active, price: active, retire: active, restore: !active },
    };
  }

  /** Each id given must be a row of the tenant; a retired category takes no new items. */
  private async checkRefs(
    tx: DbTransaction,
    tenantId: string,
    refs: {
      unitId?: string | undefined;
      categoryId?: string | null | undefined;
      defaultTaxCodeId?: string | null | undefined;
    },
  ): Promise<void> {
    if (refs.unitId !== undefined) {
      const [unit] = await tx
        .select({ id: salesUnits.id })
        .from(salesUnits)
        .where(and(eq(salesUnits.tenantId, tenantId), eq(salesUnits.id, refs.unitId)));
      if (!unit) throw new NotFoundException({ code: 'not_found', message: 'Unit not found' });
    }
    if (typeof refs.categoryId === 'string') {
      const [category] = await tx
        .select({ status: catalogCategories.status })
        .from(catalogCategories)
        .where(
          and(eq(catalogCategories.tenantId, tenantId), eq(catalogCategories.id, refs.categoryId)),
        );
      if (!category)
        throw new NotFoundException({ code: 'not_found', message: 'Category not found' });
      if (category.status === 'retired') throw invalidTransition('That category is retired');
    }
    if (typeof refs.defaultTaxCodeId === 'string') {
      const [code] = await tx
        .select({ id: taxCodes.id })
        .from(taxCodes)
        .where(and(eq(taxCodes.tenantId, tenantId), eq(taxCodes.id, refs.defaultTaxCodeId)));
      if (!code) throw new NotFoundException({ code: 'not_found', message: 'Tax code not found' });
    }
  }

  private async publish(tx: DbTransaction, row: ItemRow, change: ItemChange): Promise<void> {
    await this.events.publish(tx, {
      type: 'catalogue.item.changed',
      entityId: row.id,
      payload: { itemId: row.id, code: row.code, change },
    });
  }
}
