// The serial register (P7 unit S24; names/supply/api.md 4.3): one stock_serials row per physical unit for life, a
// history line per status change, and the link between movements and the units they moved. Called only by
// StockLedgerService, always inside the caller's transaction. Every command takes the item's advisory lock before it
// locks a unit row, then locks rows in ascending id: StockLedgerService calls lockUnits once per line (items in
// sorted order), so two commands on one item queue on the item lock instead of locking units in opposite orders.
import {
  canTransitionStockSerial,
  DecimalString,
  NonNegativeDecimalString,
  SerialNoSchema,
  type StockSerialStatus,
} from '@bos/contracts';
import {
  receiptLines,
  receipts,
  stockMovementSerials,
  stockSerialEvents,
  stockSerials,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { Actor, DbTransaction, TxScope } from '../../../../platform/db/tx';
import type {
  SerialChangeInput,
  SerialDocumentRef,
  SerialEnterInput,
  SerialLockInput,
  SerialRegisterPort,
  SerialUnit,
} from '../../ports/serial-register.port';
import {
  firstRepeat,
  PLACED_STATUSES,
  REOPEN_STATUSES,
  serialDuplicate,
  serialItemLockKey,
  serialNotAvailable,
  STATUS_WORDS,
} from './serial.rules';

type SerialRow = typeof stockSerials.$inferSelect;

const NOT_AVAILABLE = 'A chosen serial number is not available.';
const UNIQUE_KEY = 'stock_serials_tenant_org_item_serial_unique';

function programmingError(what: string): Error {
  return new Error(`serial register: ${what}`);
}

function isUniqueSerialError(error: unknown): boolean {
  const cause =
    (error as { cause?: { code?: string; constraint?: string } } | null)?.cause ??
    (error as { code?: string; constraint?: string } | null);
  return cause?.code === '23505' && cause.constraint === UNIQUE_KEY;
}

function toUnit(row: SerialRow): SerialUnit {
  return { serialId: row.id, serialNo: row.serialNo, costNpr: row.costNpr };
}

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

@Injectable()
export class SerialRegisterService implements SerialRegisterPort {
  async enter(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: SerialEnterInput,
  ): Promise<SerialUnit[]> {
    this.assertUser(actor);
    if (input.units.length === 0) return [];
    const wanted = input.units.map((unit) => {
      const serialNo = SerialNoSchema.safeParse(unit.serialNo);
      if (!serialNo.success) throw programmingError('a serial number must be 1 to 100 characters');
      if (!NonNegativeDecimalString.safeParse(unit.costNpr).success) {
        throw programmingError('a unit cost must be a non-negative decimal');
      }
      return { serialNo: serialNo.data, costNpr: unit.costNpr };
    });
    const repeated = firstRepeat(wanted.map((u) => u.serialNo));
    if (repeated !== null) throw serialDuplicate(`Serial ${repeated} is entered twice.`);

    await this.lockItem(tx, scope, input.itemId);
    const existing = await tx
      .select()
      .from(stockSerials)
      .where(
        and(
          eq(stockSerials.tenantId, scope.tenantId),
          eq(stockSerials.organizationId, scope.organizationId),
          eq(stockSerials.itemId, input.itemId),
          inArray(
            sql`lower(${stockSerials.serialNo})`,
            wanted.map((u) => u.serialNo.toLowerCase()),
          ),
        ),
      )
      .orderBy(asc(stockSerials.id))
      .for('update');
    const byNumber = new Map(existing.map((row) => [row.serialNo.toLowerCase(), row]));

    for (const unit of wanted) {
      const row = byNumber.get(unit.serialNo.toLowerCase());
      if (row && !REOPEN_STATUSES.includes(row.status)) {
        const receiptNumber = await this.receiptNumberOf(tx, scope, row.receiptLineId);
        throw serialDuplicate(
          receiptNumber === null
            ? `Serial ${unit.serialNo} is already recorded for this item (${STATUS_WORDS[row.status]}).`
            : `Serial ${unit.serialNo} is already in stock. It came in on receipt ${receiptNumber}.`,
        );
      }
    }

    const place = input.place;
    const entered = new Map<string, { row: SerialRow; fromStatus: StockSerialStatus | null }>();
    for (const unit of wanted) {
      const row = byNumber.get(unit.serialNo.toLowerCase());
      if (!row) continue;
      const [reopened] = await tx
        .update(stockSerials)
        .set({
          status: input.toStatus,
          warehouseId: place.warehouseId,
          locationId: place.locationId,
          batchId: place.batchId,
          costNpr: unit.costNpr,
          receiptLineId: input.receiptLineId,
          vendorId: input.vendorId,
          vendorWarrantyUntil: input.vendorWarrantyUntil,
          customerPartyId: null,
          salesOrderId: null,
          projectId: null,
          deliveryOrderLineId: null,
          customerWarrantyUntil: null,
          version: sql`${stockSerials.version} + 1`,
          updatedAt: new Date(),
        })
        .where(this.byId(scope, row.id))
        .returning();
      if (!reopened) throw programmingError('a locked unit disappeared');
      entered.set(unit.serialNo.toLowerCase(), { row: reopened, fromStatus: row.status });
    }

    const fresh = wanted.filter((u) => !byNumber.has(u.serialNo.toLowerCase()));
    if (fresh.length > 0) {
      let inserted: SerialRow[];
      try {
        inserted = await tx
          .insert(stockSerials)
          .values(
            fresh.map((unit) => ({
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              itemId: input.itemId,
              serialNo: unit.serialNo,
              status: input.toStatus,
              warehouseId: place.warehouseId,
              locationId: place.locationId,
              batchId: place.batchId,
              costNpr: unit.costNpr,
              receiptLineId: input.receiptLineId,
              vendorId: input.vendorId,
              vendorWarrantyUntil: input.vendorWarrantyUntil,
            })),
          )
          .returning();
      } catch (error) {
        if (isUniqueSerialError(error)) {
          throw serialDuplicate(
            `Serial ${fresh[0]?.serialNo ?? ''} is already recorded for this item.`,
          );
        }
        throw error;
      }
      for (const row of inserted) {
        entered.set(row.serialNo.toLowerCase(), { row, fromStatus: null });
      }
    }

    const ordered = wanted.map((unit) => {
      const hit = entered.get(unit.serialNo.toLowerCase());
      if (!hit) throw programmingError('an entered unit is missing');
      return hit;
    });
    await this.writeHistory(
      tx,
      scope,
      actor,
      ordered.map((e) => ({
        serialId: e.row.id,
        fromStatus: e.fromStatus,
        toStatus: input.toStatus,
      })),
      input.movementId,
      input.document,
    );
    return ordered.map((e) => toUnit(e.row));
  }

  async change(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: SerialChangeInput,
  ): Promise<SerialUnit[]> {
    this.assertUser(actor);
    const ids = unique(input.serialIds);
    if (ids.length === 0) return [];
    const rows = await this.lockRows(tx, scope, input.itemId, ids);
    for (const id of ids) {
      const row = this.rowOf(rows, id);
      if (!canTransitionStockSerial(row.status, input.toStatus)) {
        throw serialNotAvailable(
          `Serial ${row.serialNo} is ${STATUS_WORDS[row.status]} and cannot become ${STATUS_WORDS[input.toStatus]}.`,
        );
      }
    }
    let place: { warehouseId: string | null; locationId: string | null; batchId: string | null } = {
      warehouseId: null,
      locationId: null,
      batchId: null,
    };
    if (PLACED_STATUSES.includes(input.toStatus)) {
      if (input.place === null) throw programmingError('a placed status needs a place');
      place = {
        warehouseId: input.place.warehouseId,
        locationId: input.place.locationId,
        batchId: input.place.batchId,
      };
    }
    let delivery = {};
    if (input.toStatus === 'delivered') {
      if (!input.delivery) throw programmingError('a delivered unit needs its delivery');
      delivery = {
        customerPartyId: input.delivery.customerPartyId,
        salesOrderId: input.delivery.salesOrderId,
        projectId: input.delivery.projectId,
        deliveryOrderLineId: input.delivery.deliveryOrderLineId,
        customerWarrantyUntil: input.delivery.customerWarrantyUntil,
      };
    }
    const changed: SerialRow[] = [];
    for (const id of ids) {
      const [row] = await tx
        .update(stockSerials)
        .set({
          status: input.toStatus,
          ...place,
          ...delivery,
          version: sql`${stockSerials.version} + 1`,
          updatedAt: new Date(),
        })
        .where(this.byId(scope, id))
        .returning();
      if (!row) throw programmingError('a locked unit disappeared');
      changed.push(row);
    }
    await this.writeHistory(
      tx,
      scope,
      actor,
      ids.map((id) => ({
        serialId: id,
        fromStatus: this.rowOf(rows, id).status,
        toStatus: input.toStatus,
      })),
      input.movementId,
      input.document,
    );
    return changed.map(toUnit);
  }

  async lockUnits(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: SerialLockInput,
  ): Promise<SerialUnit[]> {
    this.assertUser(actor);
    const ids = unique(input.serialIds);
    if (ids.length === 0) {
      await this.lockItem(tx, scope, input.itemId);
      return [];
    }
    const rows = await this.lockRows(tx, scope, input.itemId, ids);
    const at = input.at;
    if (at !== null) {
      for (const id of ids) {
        const row = this.rowOf(rows, id);
        // Refused here, before StockLedgerService writes the movement: a unit without a place is not in the cost
        // pool, so a movement valued at its cost could drive the pool below zero.
        if (!PLACED_STATUSES.includes(row.status)) {
          throw serialNotAvailable(
            `Serial ${row.serialNo} is ${STATUS_WORDS[row.status]} and not at this location.`,
          );
        }
        if (row.locationId !== at.locationId || row.batchId !== at.batchId) {
          throw serialNotAvailable(`Serial ${row.serialNo} is not at this location.`);
        }
      }
    }
    if (input.allowedStatuses !== undefined) {
      for (const id of ids) {
        const row = this.rowOf(rows, id);
        if (!input.allowedStatuses.includes(row.status)) {
          throw serialNotAvailable(
            `Serial ${row.serialNo} is ${STATUS_WORDS[row.status]} and is not available for this operation.`,
          );
        }
      }
    }
    return ids.map((id) => toUnit(this.rowOf(rows, id)));
  }

  async adjustCost(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: { serialId: string; deltaNpr: string }[],
  ): Promise<void> {
    this.assertUser(actor);
    if (input.length === 0) return;
    for (const line of input) {
      if (!DecimalString.safeParse(line.deltaNpr).success) {
        throw programmingError('a cost delta must be a decimal');
      }
    }
    const ids = unique(input.map((l) => l.serialId));
    const rows = await tx
      .select()
      .from(stockSerials)
      .where(
        and(
          eq(stockSerials.tenantId, scope.tenantId),
          eq(stockSerials.organizationId, scope.organizationId),
          inArray(stockSerials.id, ids),
        ),
      )
      .orderBy(asc(stockSerials.id))
      .for('update');
    if (rows.length < ids.length) throw serialNotAvailable(NOT_AVAILABLE);
    for (const row of rows) {
      if (!PLACED_STATUSES.includes(row.status)) {
        throw serialNotAvailable(
          `Serial ${row.serialNo} is ${STATUS_WORDS[row.status]} and is not in stock.`,
        );
      }
    }
    const costs = new Map(rows.map((row) => [row.id, new Dec(row.costNpr)]));
    for (const line of input) {
      const next = (costs.get(line.serialId) ?? new Dec(0)).plus(line.deltaNpr);
      if (next.isNegative()) throw programmingError('a unit cost cannot go below zero');
      costs.set(line.serialId, next);
    }
    for (const id of ids) {
      await tx
        .update(stockSerials)
        .set({
          costNpr: (costs.get(id) ?? new Dec(0)).toFixed(2),
          version: sql`${stockSerials.version} + 1`,
          updatedAt: new Date(),
        })
        .where(this.byId(scope, id));
    }
  }

  private assertUser(actor: Actor): void {
    if (actor.kind !== 'user') throw programmingError('a serial change needs a user actor');
  }

  /** The item's transaction advisory lock, taken before any unit row of the item (re-granted within one transaction). */
  private async lockItem(tx: DbTransaction, scope: TxScope, itemId: string): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${serialItemLockKey(scope, itemId)}::text, 0))`,
    );
  }

  private async lockRows(
    tx: DbTransaction,
    scope: TxScope,
    itemId: string,
    ids: readonly string[],
  ): Promise<Map<string, SerialRow>> {
    await this.lockItem(tx, scope, itemId);
    const rows = await tx
      .select()
      .from(stockSerials)
      .where(
        and(
          eq(stockSerials.tenantId, scope.tenantId),
          eq(stockSerials.organizationId, scope.organizationId),
          eq(stockSerials.itemId, itemId),
          inArray(stockSerials.id, [...ids]),
        ),
      )
      .orderBy(asc(stockSerials.id))
      .for('update');
    if (rows.length < ids.length) throw serialNotAvailable(NOT_AVAILABLE);
    return new Map(rows.map((row) => [row.id, row]));
  }

  private rowOf(rows: ReadonlyMap<string, SerialRow>, id: string): SerialRow {
    const row = rows.get(id);
    if (!row) throw serialNotAvailable(NOT_AVAILABLE);
    return row;
  }

  private byId(scope: TxScope, id: string) {
    return and(
      eq(stockSerials.tenantId, scope.tenantId),
      eq(stockSerials.organizationId, scope.organizationId),
      eq(stockSerials.id, id),
    );
  }

  private async receiptNumberOf(
    tx: DbTransaction,
    scope: TxScope,
    receiptLineId: string | null,
  ): Promise<string | null> {
    if (receiptLineId === null) return null;
    const [row] = await tx
      .select({ number: receipts.number })
      .from(receiptLines)
      .innerJoin(
        receipts,
        and(
          eq(receipts.tenantId, receiptLines.tenantId),
          eq(receipts.organizationId, receiptLines.organizationId),
          eq(receipts.id, receiptLines.receiptId),
        ),
      )
      .where(
        and(
          eq(receiptLines.tenantId, scope.tenantId),
          eq(receiptLines.organizationId, scope.organizationId),
          eq(receiptLines.id, receiptLineId),
        ),
      );
    return row?.number ?? null;
  }

  private async writeHistory(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    rows: { serialId: string; fromStatus: StockSerialStatus | null; toStatus: StockSerialStatus }[],
    movementId: string | null,
    document: SerialDocumentRef,
  ): Promise<void> {
    if (rows.length === 0) return;
    await tx.insert(stockSerialEvents).values(
      rows.map((row) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        serialId: row.serialId,
        fromStatus: row.fromStatus,
        toStatus: row.toStatus,
        movementId,
        documentType: document.documentType,
        documentId: document.documentId,
        changedBy: actor.id,
      })),
    );
    if (movementId !== null) {
      await tx.insert(stockMovementSerials).values(
        rows.map((row) => ({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          movementId,
          serialId: row.serialId,
        })),
      );
    }
  }
}
