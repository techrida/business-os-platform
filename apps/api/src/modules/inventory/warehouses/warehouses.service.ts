// Warehouses and their locations (unit S21): list, add, change, make default and retire warehouses; add, rename,
// retire and restore storage locations. Rows are retired, never deleted. The route's @Can decides who may call;
// every row is read and locked inside the acting entity first, so another entity's id answers 404.
import type {
  CreateWarehouseBody,
  CreateWarehouseLocationBody,
  ListWarehousesQuery,
  UpdateWarehouseBody,
  UpdateWarehouseLocationBody,
  WarehouseLocationView,
  WarehouseVersionBody,
  WarehouseView,
} from '@bos/contracts';
import { scoped, stockBalances, warehouseLocations, warehouses } from '@bos/db';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import {
  DEFAULT_LOCATIONS,
  locationView,
  WAREHOUSE_AUDIT_ENTITY,
  WAREHOUSE_LOCATION_AUDIT_ENTITY,
  warehouseView,
} from './warehouse.rules';
import { WarehousesCaller } from './warehouses.caller';

type WarehouseRow = typeof warehouses.$inferSelect;
type LocationRow = typeof warehouseLocations.$inferSelect;

const invalidTransition = (message: string) =>
  new ConflictException({ code: 'invalid_transition', message });

const RETIRED = 'This warehouse is retired';

/** The 409 message for each unique index a write can hit. */
const UNIQUE_MESSAGES: Record<string, string> = {
  warehouses_tenant_org_code_unique: 'A warehouse with this code already exists in this company',
  warehouses_tenant_org_default_unique:
    'Another warehouse was made the default at the same time. Reload and try again.',
  warehouse_locations_tenant_org_warehouse_code_unique:
    'A location with this code already exists in this warehouse',
};

/** A 23505 on one of the known indexes becomes 409 `conflict`; anything else is rethrown. */
function mapUnique(error: unknown): never {
  const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
  const message = pg?.code === '23505' ? UNIQUE_MESSAGES[pg.constraint ?? ''] : undefined;
  if (message !== undefined) throw new ConflictException({ code: 'conflict', message });
  throw error;
}

@Injectable()
export class WarehousesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WarehousesCaller,
    private readonly audit: AuditService,
  ) {}

  list(query: ListWarehousesQuery): Promise<WarehouseView[]> {
    return this.read(async (tx, scope) => {
      const rows = await tx
        .select()
        .from(warehouses)
        .where(
          scoped(scope).where(
            warehouses,
            query.status?.length ? inArray(warehouses.status, query.status) : undefined,
          ),
        )
        .orderBy(desc(warehouses.isDefault), asc(sql`lower(${warehouses.code})`));
      const locations = await this.locationsOf(
        tx,
        scope,
        rows.map((r) => r.id),
      );
      return rows.map((r) => warehouseView(r, locations));
    });
  }

  get(id: string): Promise<WarehouseView> {
    return this.read(async (tx, scope) => {
      const [row] = await tx
        .select()
        .from(warehouses)
        .where(scoped(scope).where(warehouses, eq(warehouses.id, id)));
      if (!row) throw notFound('Warehouse not found');
      return warehouseView(row, await this.locationsOf(tx, scope, [row.id]));
    });
  }

  async create(body: CreateWarehouseBody, key: string): Promise<WarehouseView> {
    try {
      return await this.command(
        'inventory.warehouse.create',
        key,
        null,
        body,
        201,
        async (tx, scope) => {
          const [active] = await tx
            .select({ n: count() })
            .from(warehouses)
            .where(scoped(scope).where(warehouses, eq(warehouses.status, 'active')));
          const makeDefault = body.isDefault === true || (active?.n ?? 0) === 0;
          if (makeDefault) await this.clearDefault(tx, scope);

          const [row] = await tx
            .insert(warehouses)
            .values({
              ...scope,
              code: body.code,
              name: body.name,
              address: body.address ?? null,
              isDefault: makeDefault,
            })
            .returning();
          const locations = await tx
            .insert(warehouseLocations)
            .values(DEFAULT_LOCATIONS.map((l) => ({ ...scope, warehouseId: row!.id, ...l })))
            .returning();
          const view = warehouseView(row!, locations);
          await this.audit.record(tx, {
            action: 'inventory.warehouse.created',
            entityType: WAREHOUSE_AUDIT_ENTITY,
            entityId: row!.id,
            after: view,
          });
          for (const location of locations) {
            await this.audit.record(tx, {
              action: 'inventory.location.created',
              entityType: WAREHOUSE_LOCATION_AUDIT_ENTITY,
              entityId: location.id,
              after: locationView(location),
            });
          }
          return view;
        },
      );
    } catch (error) {
      return mapUnique(error);
    }
  }

  async update(id: string, body: UpdateWarehouseBody, key: string): Promise<WarehouseView> {
    try {
      return await this.command(
        'inventory.warehouse.update',
        key,
        id,
        body,
        200,
        async (tx, scope) => {
          const before = await this.lockWarehouse(tx, scope, id);
          if (before.status === 'retired') throw invalidTransition(RETIRED);
          if (body.isDefault === true && !before.isDefault) await this.clearDefault(tx, scope);

          const set: Partial<typeof warehouses.$inferInsert> = { updatedAt: new Date() };
          if (body.name !== undefined) set.name = body.name;
          if (body.address !== undefined) set.address = body.address;
          if (body.isDefault === true) set.isDefault = true;
          const row = await updateVersioned(tx, warehouses, id, body.expectedVersion, set);

          const locations = await this.locationsOf(tx, scope, [id]);
          const view = warehouseView(row, locations);
          await this.audit.record(tx, {
            action: 'inventory.warehouse.updated',
            entityType: WAREHOUSE_AUDIT_ENTITY,
            entityId: id,
            before: warehouseView(before, locations),
            after: view,
          });
          return view;
        },
      );
    } catch (error) {
      return mapUnique(error);
    }
  }

  retire(id: string, body: WarehouseVersionBody, key: string): Promise<WarehouseView> {
    return this.command('inventory.warehouse.retire', key, id, body, 200, async (tx, scope) => {
      const before = await this.lockWarehouse(tx, scope, id);
      if (before.status === 'retired') throw invalidTransition(RETIRED);
      if (before.isDefault) {
        throw invalidTransition(
          'The default warehouse cannot be retired. Make another warehouse the default first.',
        );
      }
      if (await this.holdsStock(tx, scope, eq(stockBalances.warehouseId, id))) {
        throw invalidTransition('This warehouse still holds stock');
      }
      const now = new Date();
      const row = await updateVersioned(tx, warehouses, id, body.expectedVersion, {
        status: 'retired',
        retiredAt: now,
        updatedAt: now,
      });
      const locations = await this.locationsOf(tx, scope, [id]);
      const view = warehouseView(row, locations);
      await this.audit.record(tx, {
        action: 'inventory.warehouse.retired',
        entityType: WAREHOUSE_AUDIT_ENTITY,
        entityId: id,
        before: warehouseView(before, locations),
        after: view,
      });
      return view;
    });
  }

  async listLocations(id: string): Promise<WarehouseLocationView[]> {
    return (await this.get(id)).locations;
  }

  async createLocation(
    id: string,
    body: CreateWarehouseLocationBody,
    key: string,
  ): Promise<WarehouseLocationView> {
    try {
      return await this.command(
        'inventory.location.create',
        key,
        id,
        body,
        201,
        async (tx, scope) => {
          const wh = await this.lockWarehouse(tx, scope, id);
          if (wh.status === 'retired') throw invalidTransition(RETIRED);
          const [row] = await tx
            .insert(warehouseLocations)
            .values({
              ...scope,
              warehouseId: id,
              code: body.code,
              name: body.name,
              kind: 'storage',
            })
            .returning();
          const view = locationView(row!);
          await this.audit.record(tx, {
            action: 'inventory.location.created',
            entityType: WAREHOUSE_LOCATION_AUDIT_ENTITY,
            entityId: row!.id,
            after: view,
          });
          return view;
        },
      );
    } catch (error) {
      return mapUnique(error);
    }
  }

  async updateLocation(
    id: string,
    locationId: string,
    body: UpdateWarehouseLocationBody,
    key: string,
  ): Promise<WarehouseLocationView> {
    try {
      return await this.command(
        'inventory.location.update',
        key,
        locationId,
        { warehouseId: id, ...body },
        200,
        async (tx, scope) => {
          const wh = await this.lockWarehouse(tx, scope, id);
          const before = await this.lockLocation(tx, scope, id, locationId);
          if (body.status !== undefined && body.status !== before.status) {
            if (before.kind !== 'storage') {
              throw invalidTransition('The quarantine and in-transit locations cannot be retired');
            }
            if (body.status === 'active' && wh.status === 'retired') {
              throw invalidTransition(RETIRED);
            }
            if (
              body.status === 'retired' &&
              (await this.holdsStock(tx, scope, eq(stockBalances.locationId, locationId)))
            ) {
              throw invalidTransition('This location still holds stock');
            }
          }
          const set: Partial<typeof warehouseLocations.$inferInsert> = { updatedAt: new Date() };
          if (body.name !== undefined) set.name = body.name;
          if (body.status !== undefined) set.status = body.status;
          const row = await updateVersioned(
            tx,
            warehouseLocations,
            locationId,
            body.expectedVersion,
            set,
          );
          const view = locationView(row);
          const retired = before.status !== 'retired' && row.status === 'retired';
          await this.audit.record(tx, {
            action: retired ? 'inventory.location.retired' : 'inventory.location.updated',
            entityType: WAREHOUSE_LOCATION_AUDIT_ENTITY,
            entityId: locationId,
            before: locationView(before),
            after: view,
          });
          return view;
        },
      );
    } catch (error) {
      return mapUnique(error);
    }
  }

  // -------------------------------------------------------------------------------------------

  /** Whether any stock balance row of this entity matching `where` has a quantity above zero (S22 hand-off). */
  private async holdsStock(tx: DbTransaction, scope: TxScope, where: SQL): Promise<boolean> {
    const [row] = await tx
      .select({ id: stockBalances.id })
      .from(stockBalances)
      .where(
        and(
          eq(stockBalances.tenantId, scope.tenantId),
          eq(stockBalances.organizationId, scope.organizationId),
          where,
          gt(stockBalances.quantity, '0'),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /** A read in its own READ_ONLY transaction, with the tenant and entity set (R-07). */
  private read<T>(work: (tx: DbTransaction, scope: TxScope) => Promise<T>): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => await work(tx, scope), READ_ONLY);
  }

  /** One write: transaction and the Idempotency-Key replay keyed to the entity and the row. */
  private async command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope) }),
      );
      return done.response;
    });
  }

  private async lockWarehouse(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<WarehouseRow> {
    const [row] = await tx
      .select()
      .from(warehouses)
      .where(scoped(scope).where(warehouses, eq(warehouses.id, id)))
      .for('update');
    if (!row) throw notFound('Warehouse not found');
    return row;
  }

  private async lockLocation(
    tx: DbTransaction,
    scope: TxScope,
    warehouseId: string,
    locationId: string,
  ): Promise<LocationRow> {
    const [row] = await tx
      .select()
      .from(warehouseLocations)
      .where(
        scoped(scope).where(
          warehouseLocations,
          and(
            eq(warehouseLocations.id, locationId),
            eq(warehouseLocations.warehouseId, warehouseId),
          ),
        ),
      )
      .for('update');
    if (!row) throw notFound('Location not found');
    return row;
  }

  private async locationsOf(
    tx: DbTransaction,
    scope: TxScope,
    warehouseIds: readonly string[],
  ): Promise<LocationRow[]> {
    if (warehouseIds.length === 0) return [];
    return await tx
      .select()
      .from(warehouseLocations)
      .where(
        scoped(scope).where(
          warehouseLocations,
          inArray(warehouseLocations.warehouseId, [...warehouseIds]),
        ),
      );
  }

  /** Takes the default flag off the entity's current default warehouse, if it has one. */
  private async clearDefault(tx: DbTransaction, scope: TxScope): Promise<void> {
    const [current] = await tx
      .select()
      .from(warehouses)
      .where(scoped(scope).where(warehouses, eq(warehouses.isDefault, true)))
      .for('update');
    if (!current) return;
    const [row] = await tx
      .update(warehouses)
      .set({ isDefault: false, version: sql`${warehouses.version} + 1`, updatedAt: new Date() })
      .where(scoped(scope).where(warehouses, eq(warehouses.id, current.id)))
      .returning();
    const locations = await this.locationsOf(tx, scope, [current.id]);
    await this.audit.record(tx, {
      action: 'inventory.warehouse.updated',
      entityType: WAREHOUSE_AUDIT_ENTITY,
      entityId: current.id,
      before: warehouseView(current, locations),
      after: warehouseView(row!, locations),
      meta: { reason: 'default_moved' },
    });
  }
}

function notFound(message: string): NotFoundException {
  return new NotFoundException({ code: 'not_found', message });
}
