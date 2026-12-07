// The single writer of the stock ledger (P7 unit S22; names/supply/api.md 4.5). Every stock movement, reservation and
// batch row is written here, inside the caller's transaction. Balances and cost pools follow by database trigger
// (0736). Locks are transaction advisory locks taken in STOCK_LOCK_ORDER: balance, serial, cost.
import { DecimalString, NonNegativeDecimalString, QuantityString } from '@bos/contracts';
import {
  catalogItems,
  stockBalances,
  stockBatches,
  stockItemCosts,
  stockMovements,
  stockReservations,
  warehouseLocations,
  warehouses,
} from '@bos/db';
import { applyToPool, averageCostOut, type CostPool, Dec } from '@bos/money-rules';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ZodType } from 'zod';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { kathmanduDay } from '../../quotations/reference/reference.types';
import {
  SERIAL_REGISTER_PORT,
  type SerialDocumentRef,
  type SerialLockInput,
  type SerialRegisterPort,
  type SerialUnit,
} from '../ports/serial-register.port';
import type {
  PostedMovement,
  StockBatchInput,
  StockCoverage,
  StockDocumentRef,
  StockInLine,
  StockMoveLine,
  StockOutLine,
  StockPlace,
  StockReleaseLine,
  StockReserveLine,
  StockRevalueLine,
} from './stock-ledger.types';
import {
  type BalanceLockKey,
  sortBalanceKeys,
  stockBalanceLockKey,
  stockItemCostLockKey,
} from './stock-lock-order';
import {
  arrivalStatus,
  isStockShortError,
  movementKey,
  OUT_SERIAL_STATUS,
  signed,
  stockInsufficient,
} from './stock.rules';

interface StockItem {
  id: string;
  code: string;
  name: string;
  tracking: 'none' | 'serial' | 'batch';
  categoryId: string;
}
interface StockLocation {
  id: string;
  warehouseId: string;
  kind: 'storage' | 'quarantine' | 'transit';
  /** The location and its warehouse are both active: new stock may arrive here. */
  open: boolean;
}
interface Balance {
  quantity: Dec;
  reserved: Dec;
}
type MovementRow = typeof stockMovements.$inferSelect;
type MovementInsert = Pick<
  typeof stockMovements.$inferInsert,
  | 'itemId'
  | 'warehouseId'
  | 'locationId'
  | 'batchId'
  | 'movementType'
  | 'quantity'
  | 'valueNpr'
  | 'sourceLineId'
  | 'reversesMovementId'
>;

const balanceKeyOf = (k: BalanceLockKey): string =>
  `${k.itemId}|${k.locationId}|${k.batchId ?? '-'}`;
const placeKey = (itemId: string, place: StockPlace): BalanceLockKey => ({
  itemId,
  locationId: place.locationId,
  batchId: place.batchId,
});
const sumDec = (values: readonly string[]): Dec =>
  values.reduce((total, v) => total.plus(v), new Dec(0));

function itemNotFound(): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: 'Item not found' });
}
function locationNotFound(): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: 'Location not found' });
}
function programmingError(what: string): Error {
  return new Error(`stock ledger: ${what}`);
}
function serialDocument(doc: StockDocumentRef): SerialDocumentRef {
  if (doc.sourceType === 'vendor_bill')
    throw programmingError('a vendor bill moves no serial unit');
  return { documentType: doc.sourceType, documentId: doc.sourceId };
}

@Injectable()
export class StockLedgerService {
  constructor(@Inject(SERIAL_REGISTER_PORT) private readonly serials: SerialRegisterPort) {}

  async ensureBatch(
    tx: DbTransaction,
    scope: TxScope,
    itemId: string,
    batch: StockBatchInput,
  ): Promise<string> {
    const item = (await this.loadItems(tx, scope, [itemId])).get(itemId);
    if (item?.tracking !== 'batch') {
      throw new UnprocessableEntityException({
        code: 'batch_required',
        message: `${item?.code ?? itemId} does not track batches.`,
      });
    }
    const batchNo = batch.batchNo.trim();
    await tx
      .insert(stockBatches)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        itemId,
        batchNo,
        expiryOn: batch.expiryOn,
        manufacturedOn: batch.manufacturedOn,
        vendorId: batch.vendorId,
      })
      .onConflictDoNothing({
        target: [
          stockBatches.tenantId,
          stockBatches.organizationId,
          stockBatches.itemId,
          stockBatches.batchNo,
        ],
      });
    const [row] = await tx
      .select({ id: stockBatches.id })
      .from(stockBatches)
      .where(
        and(
          eq(stockBatches.tenantId, scope.tenantId),
          eq(stockBatches.organizationId, scope.organizationId),
          eq(stockBatches.itemId, itemId),
          eq(stockBatches.batchNo, batchNo),
        ),
      );
    if (!row) throw programmingError('batch conflicted but cannot be read');
    return row.id;
  }

  async postIn(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    doc: StockDocumentRef,
    lines: StockInLine[],
  ): Promise<PostedMovement[]> {
    this.assertUser(actor);
    this.assertDate(doc);
    if (lines.length === 0) return [];
    for (const line of lines) {
      this.checkNumber(line.quantity, QuantityString, 'the quantity must be a positive decimal');
      this.checkNumber(
        line.valueNpr,
        NonNegativeDecimalString,
        'the value must be a decimal of 0 or more',
      );
      if (line.newSerials && !sumDec(line.newSerials.map((s) => s.costNpr)).equals(line.valueNpr)) {
        throw programmingError('the serial costs must sum to the line value');
      }
    }
    const items = await this.loadItems(
      tx,
      scope,
      lines.map((l) => l.itemId),
    );
    const locations = await this.loadLocations(
      tx,
      scope,
      lines.map((l) => l.place),
    );
    for (const line of lines) {
      this.checkTracking(
        this.item(items, line.itemId),
        line.quantity,
        (line.newSerials?.length ?? 0) + (line.returningSerialIds?.length ?? 0),
        line.place.batchId,
      );
    }
    const keyOf = (l: StockInLine): string =>
      movementKey({
        sourceLineId: l.sourceLineId,
        movementType: l.movementType,
        locationId: l.place.locationId,
        batchId: l.place.batchId,
        reversesMovementId: l.reversesMovementId ?? null,
      });
    this.assertDistinct(lines.map(keyOf), 'a movement line is listed twice');
    this.assertDistinct(
      lines.flatMap((l) => l.returningSerialIds ?? []),
      'a serial unit is listed twice',
    );
    const stored = await this.existingMovements(
      tx,
      scope,
      doc,
      lines.map((l) => l.sourceLineId),
    );
    let fresh = lines.filter((l) => !stored.has(keyOf(l)));
    const posted = new Map<StockInLine, PostedMovement>();
    if (fresh.length > 0) {
      await this.lockBalances(
        tx,
        scope,
        fresh.map((l) => placeKey(l.itemId, l.place)),
      );
      await this.addLate(tx, scope, doc, stored, fresh);
      fresh = fresh.filter((l) => !stored.has(keyOf(l)));
      await this.lockSerials(
        tx,
        scope,
        actor,
        fresh
          .filter((l) => this.item(items, l.itemId).tracking === 'serial')
          .map((l) => ({
            itemId: l.itemId,
            serialIds: l.returningSerialIds ?? [],
            at: null,
            allowedStatuses:
              l.movementType === 'customer_return'
                ? ['delivered']
                : l.movementType === 'issue_reversal'
                  ? ['issued']
                  : [],
          })),
      );
      await this.lockCosts(
        tx,
        scope,
        fresh.map((l) => l.itemId),
      );
      await this.addLate(tx, scope, doc, stored, fresh);
      fresh = fresh.filter((l) => !stored.has(keyOf(l)));
      this.assertOpen(
        locations,
        fresh.map((l) => l.place),
      );
      for (const line of fresh) {
        const item = this.item(items, line.itemId);
        const location = this.location(locations, line.place.locationId);
        const row = await this.insertMovement(tx, scope, actor, doc, {
          itemId: line.itemId,
          warehouseId: line.place.warehouseId,
          locationId: line.place.locationId,
          batchId: line.place.batchId,
          movementType: line.movementType,
          quantity: signed(line.quantity, 'in'),
          valueNpr: signed(line.valueNpr, 'in'),
          sourceLineId: line.sourceLineId,
          reversesMovementId: line.reversesMovementId ?? null,
        });
        let units: SerialUnit[] = [];
        if (line.newSerials && line.newSerials.length > 0) {
          units = await this.serials.enter(tx, scope, actor, {
            itemId: line.itemId,
            place: line.place,
            toStatus: arrivalStatus(location.kind, false),
            units: line.newSerials,
            receiptLineId: line.receiptLineId ?? null,
            vendorId: line.vendorId ?? null,
            vendorWarrantyUntil: line.vendorWarrantyUntil ?? null,
            movementId: row.id,
            document: serialDocument(doc),
          });
        }
        if (line.returningSerialIds && line.returningSerialIds.length > 0) {
          units = await this.serials.change(tx, scope, actor, {
            itemId: line.itemId,
            serialIds: line.returningSerialIds,
            toStatus:
              line.movementType === 'customer_return'
                ? 'quarantine'
                : arrivalStatus(location.kind, false),
            place: line.place,
            movementId: row.id,
            document: serialDocument(doc),
          });
        }
        posted.set(line, this.toPosted(row, item, units));
      }
    }
    return lines.map(
      (l) =>
        posted.get(l) ??
        this.toPosted(this.stored(stored, keyOf(l)), this.item(items, l.itemId), []),
    );
  }

  async postOut(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    doc: StockDocumentRef,
    lines: StockOutLine[],
  ): Promise<PostedMovement[]> {
    this.assertUser(actor);
    this.assertDate(doc);
    if (lines.length === 0) return [];
    for (const line of lines) {
      this.checkNumber(line.quantity, QuantityString, 'the quantity must be a positive decimal');
      if (line.exactValueNpr !== undefined) {
        this.checkNumber(
          line.exactValueNpr,
          NonNegativeDecimalString,
          'the exact value must be a decimal of 0 or more',
        );
      }
    }
    const items = await this.loadItems(
      tx,
      scope,
      lines.map((l) => l.itemId),
    );
    await this.loadLocations(
      tx,
      scope,
      lines.map((l) => l.place),
    );
    for (const line of lines) {
      this.checkTracking(
        this.item(items, line.itemId),
        line.quantity,
        line.serialIds?.length ?? 0,
        line.place.batchId,
      );
    }
    this.assertDistinct(
      lines.flatMap((l) => l.serialIds ?? []),
      'a serial unit is listed twice',
    );
    const keyOf = (l: StockOutLine): string =>
      movementKey({
        sourceLineId: l.sourceLineId,
        movementType: l.movementType,
        locationId: l.place.locationId,
        batchId: l.place.batchId,
        reversesMovementId: l.reversesMovementId ?? null,
      });
    const stored = await this.existingMovements(
      tx,
      scope,
      doc,
      lines.map((l) => l.sourceLineId),
    );
    this.assertDistinct(lines.map(keyOf), 'a movement line is listed twice');
    let fresh = lines.filter((l) => !stored.has(keyOf(l)));
    const posted = new Map<StockOutLine, PostedMovement>();
    if (fresh.length > 0) {
      const keys = fresh.map((l) => placeKey(l.itemId, l.place));
      await this.lockBalances(tx, scope, keys);
      await this.addLate(tx, scope, doc, stored, fresh);
      fresh = fresh.filter((l) => !stored.has(keyOf(l)));
      const units = await this.lockSerials(
        tx,
        scope,
        actor,
        fresh
          .filter((l) => (l.serialIds?.length ?? 0) > 0)
          .map((l) => ({ itemId: l.itemId, serialIds: l.serialIds ?? [], at: l.place })),
      );
      await this.lockCosts(
        tx,
        scope,
        fresh.map((l) => l.itemId),
      );
      await this.addLate(tx, scope, doc, stored, fresh);
      fresh = fresh.filter((l) => !stored.has(keyOf(l)));
      const reserved = fresh.filter((l) => l.fromReservation);
      const held =
        reserved.length === 0
          ? []
          : await this.openReservations(
              tx,
              scope,
              'delivery_order',
              reserved.map((l) => l.sourceLineId),
            );
      for (const line of reserved) {
        const reservation = held.find((r) => r.sourceLineId === line.sourceLineId);
        // Already released (a repeated dispatch, or released by hand): nothing to release.
        if (!reservation) continue;
        if (
          reservation.itemId !== line.itemId ||
          reservation.locationId !== line.place.locationId ||
          reservation.batchId !== line.place.batchId
        ) {
          throw new ConflictException({
            code: 'conflict',
            message: 'This line is reserved at another place.',
          });
        }
        await tx
          .update(stockReservations)
          .set({ releasedAt: new Date() })
          .where(
            and(
              eq(stockReservations.tenantId, scope.tenantId),
              eq(stockReservations.organizationId, scope.organizationId),
              eq(stockReservations.id, reservation.id),
              isNull(stockReservations.releasedAt),
            ),
          );
      }
      const balances = await this.readBalances(tx, scope, keys);
      const pools = await this.readPools(
        tx,
        scope,
        fresh.map((l) => l.itemId),
      );
      for (const line of fresh) {
        const item = this.item(items, line.itemId);
        const key = balanceKeyOf(placeKey(line.itemId, line.place));
        const balance = balances.get(key) ?? { quantity: new Dec(0), reserved: new Dec(0) };
        const available = balance.quantity.minus(balance.reserved);
        const quantity = new Dec(line.quantity);
        if (available.lessThan(quantity)) {
          throw stockInsufficient(item.code, available.toString(), line.quantity);
        }
        const pool = pools.get(line.itemId) ?? { quantity: new Dec(0), valueNpr: new Dec(0) };
        let value: Dec;
        if (line.exactValueNpr !== undefined) value = new Dec(line.exactValueNpr);
        else if (item.tracking === 'serial') {
          value = sumDec((line.serialIds ?? []).map((id) => this.unit(units, id).costNpr));
        } else value = averageCostOut(pool, quantity);
        const row = await this.mapShort(() =>
          this.insertMovement(tx, scope, actor, doc, {
            itemId: line.itemId,
            warehouseId: line.place.warehouseId,
            locationId: line.place.locationId,
            batchId: line.place.batchId,
            movementType: line.movementType,
            quantity: signed(line.quantity, 'out'),
            valueNpr: signed(value.toString(), 'out'),
            sourceLineId: line.sourceLineId,
            reversesMovementId: line.reversesMovementId ?? null,
          }),
        );
        let changed: SerialUnit[] = [];
        if (item.tracking === 'serial') {
          changed = await this.serials.change(tx, scope, actor, {
            itemId: line.itemId,
            serialIds: line.serialIds ?? [],
            toStatus: OUT_SERIAL_STATUS[line.movementType],
            place: null,
            movementId: row.id,
            document: serialDocument(doc),
            ...(line.delivery ? { delivery: line.delivery } : {}),
          });
        }
        pools.set(line.itemId, applyToPool(pool, quantity.negated(), value.negated()));
        balances.set(key, {
          quantity: balance.quantity.minus(quantity),
          reserved: balance.reserved,
        });
        posted.set(line, this.toPosted(row, item, changed));
      }
    }
    return lines.map(
      (l) =>
        posted.get(l) ??
        this.toPosted(this.stored(stored, keyOf(l)), this.item(items, l.itemId), []),
    );
  }

  async move(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    doc: StockDocumentRef,
    lines: StockMoveLine[],
  ): Promise<PostedMovement[]> {
    this.assertUser(actor);
    this.assertDate(doc);
    if (lines.length === 0) return [];
    for (const line of lines) {
      this.checkNumber(line.quantity, QuantityString, 'the quantity must be a positive decimal');
      if (line.to.batchId !== line.from.batchId) {
        throw programmingError('a move keeps its batch');
      }
      if (line.from.locationId === line.to.locationId) {
        throw programmingError('a move needs two different locations');
      }
    }
    const items = await this.loadItems(
      tx,
      scope,
      lines.map((l) => l.itemId),
    );
    const locations = await this.loadLocations(
      tx,
      scope,
      lines.flatMap((l) => [l.from, l.to]),
    );
    for (const line of lines) {
      this.checkTracking(
        this.item(items, line.itemId),
        line.quantity,
        line.serialIds?.length ?? 0,
        line.from.batchId,
      );
    }
    this.assertDistinct(
      lines.flatMap((l) => l.serialIds ?? []),
      'a serial unit is listed twice',
    );
    const keysOf = (l: StockMoveLine): [string, string] => [
      movementKey({
        sourceLineId: l.sourceLineId,
        movementType: 'transfer_out',
        locationId: l.from.locationId,
        batchId: l.from.batchId,
        reversesMovementId: null,
      }),
      movementKey({
        sourceLineId: l.sourceLineId,
        movementType: 'transfer_in',
        locationId: l.to.locationId,
        batchId: l.to.batchId,
        reversesMovementId: null,
      }),
    ];
    const stored = await this.existingMovements(
      tx,
      scope,
      doc,
      lines.map((l) => l.sourceLineId),
    );
    this.assertDistinct(
      lines.flatMap((l) => keysOf(l)),
      'a movement line is listed twice',
    );
    const unposted = (all: readonly StockMoveLine[]): StockMoveLine[] =>
      all.filter((line) => {
        const [outKey, inKey] = keysOf(line);
        if (stored.has(outKey) !== stored.has(inKey)) {
          throw programmingError('a move line has only one of its two movements');
        }
        return !stored.has(outKey);
      });
    let fresh = unposted(lines);
    const posted = new Map<StockMoveLine, PostedMovement[]>();
    if (fresh.length > 0) {
      const placeKeys = fresh.flatMap((l) => [
        placeKey(l.itemId, l.from),
        placeKey(l.itemId, l.to),
      ]);
      await this.lockBalances(tx, scope, placeKeys);
      await this.addLate(tx, scope, doc, stored, fresh);
      fresh = unposted(fresh);
      await this.lockSerials(
        tx,
        scope,
        actor,
        fresh
          .filter((l) => (l.serialIds?.length ?? 0) > 0)
          .map((l) => ({
            itemId: l.itemId,
            serialIds: l.serialIds ?? [],
            at: l.from,
            allowedStatuses: ['in_stock', 'quarantine'],
          })),
      );
      await this.lockCosts(
        tx,
        scope,
        fresh.map((l) => l.itemId),
      );
      await this.addLate(tx, scope, doc, stored, fresh);
      fresh = unposted(fresh);
      this.assertOpen(
        locations,
        fresh.map((l) => l.to),
      );
      // Both ends: a later line of the same call may move on from where an earlier one arrived.
      const balances = await this.readBalances(tx, scope, placeKeys);
      for (const line of fresh) {
        const item = this.item(items, line.itemId);
        const key = balanceKeyOf(placeKey(line.itemId, line.from));
        const balance = balances.get(key) ?? { quantity: new Dec(0), reserved: new Dec(0) };
        const available = balance.quantity.minus(balance.reserved);
        const quantity = new Dec(line.quantity);
        if (available.lessThan(quantity)) {
          throw stockInsufficient(item.code, available.toString(), line.quantity);
        }
        const common = {
          itemId: line.itemId,
          valueNpr: '0',
          sourceLineId: line.sourceLineId,
          reversesMovementId: null,
        };
        const outRow = await this.mapShort(() =>
          this.insertMovement(tx, scope, actor, doc, {
            ...common,
            warehouseId: line.from.warehouseId,
            locationId: line.from.locationId,
            batchId: line.from.batchId,
            movementType: 'transfer_out',
            quantity: signed(line.quantity, 'out'),
          }),
        );
        const inRow = await this.insertMovement(tx, scope, actor, doc, {
          ...common,
          warehouseId: line.to.warehouseId,
          locationId: line.to.locationId,
          batchId: line.to.batchId,
          movementType: 'transfer_in',
          quantity: signed(line.quantity, 'in'),
        });
        let units: SerialUnit[] = [];
        if (item.tracking === 'serial') {
          units = await this.serials.change(tx, scope, actor, {
            itemId: line.itemId,
            serialIds: line.serialIds ?? [],
            toStatus: arrivalStatus(
              this.location(locations, line.to.locationId).kind,
              this.location(locations, line.from.locationId).kind === 'quarantine',
            ),
            place: line.to,
            movementId: inRow.id,
            document: serialDocument(doc),
          });
        }
        balances.set(key, {
          quantity: balance.quantity.minus(quantity),
          reserved: balance.reserved,
        });
        const toKey = balanceKeyOf(placeKey(line.itemId, line.to));
        const arrived = balances.get(toKey) ?? { quantity: new Dec(0), reserved: new Dec(0) };
        balances.set(toKey, {
          quantity: arrived.quantity.plus(quantity),
          reserved: arrived.reserved,
        });
        posted.set(line, [this.toPosted(outRow, item, units), this.toPosted(inRow, item, units)]);
      }
    }
    return lines.flatMap((l) => {
      const fromCall = posted.get(l);
      if (fromCall) return fromCall;
      const item = this.item(items, l.itemId);
      return keysOf(l).map((k) => this.toPosted(this.stored(stored, k), item, []));
    });
  }

  async revalue(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    doc: StockDocumentRef,
    lines: StockRevalueLine[],
  ): Promise<PostedMovement[]> {
    this.assertUser(actor);
    this.assertDate(doc);
    for (const line of lines) {
      this.checkNumber(line.deltaNpr, DecimalString, 'the revaluation delta must be a decimal');
    }
    const moving = lines.filter((l) => !new Dec(l.deltaNpr).isZero());
    if (moving.length === 0) return [];
    for (const line of moving) {
      if (
        line.serialDeltas &&
        !sumDec(line.serialDeltas.map((d) => d.deltaNpr)).equals(line.deltaNpr)
      ) {
        throw programmingError('the serial deltas must sum to the line delta');
      }
    }
    const items = await this.loadItems(
      tx,
      scope,
      moving.map((l) => l.itemId),
    );
    for (const line of moving) {
      const serial = this.item(items, line.itemId).tracking === 'serial';
      const allocated = (line.serialDeltas?.length ?? 0) > 0;
      // A serial item's pool is the sum of its units' costs, so every change goes to named units.
      if (serial && !allocated) throw programmingError('a serial item is revalued unit by unit');
      if (!serial && allocated) throw programmingError('only a serial item takes serial deltas');
    }
    this.assertDistinct(
      moving.flatMap((l) => (l.serialDeltas ?? []).map((d) => d.serialId)),
      'a serial unit is listed twice',
    );
    const keyOf = (l: StockRevalueLine): string =>
      movementKey({
        sourceLineId: l.sourceLineId,
        movementType: 'revaluation',
        locationId: null,
        batchId: null,
        reversesMovementId: l.reversesMovementId ?? null,
      });
    const stored = await this.existingMovements(
      tx,
      scope,
      doc,
      moving.map((l) => l.sourceLineId),
    );
    this.assertDistinct(moving.map(keyOf), 'a movement line is listed twice');
    let fresh = moving.filter((l) => !stored.has(keyOf(l)));
    const posted = new Map<StockRevalueLine, PostedMovement>();
    if (fresh.length > 0) {
      // Acquire the item locks, then resolve waiting replays before checking the units' current status.
      await this.lockSerials(
        tx,
        scope,
        actor,
        fresh
          .filter((l) => (l.serialDeltas?.length ?? 0) > 0)
          .map((l) => ({ itemId: l.itemId, serialIds: [], at: null })),
      );
      await this.addLate(tx, scope, doc, stored, fresh);
      fresh = fresh.filter((l) => !stored.has(keyOf(l)));
      await this.lockSerials(
        tx,
        scope,
        actor,
        fresh
          .filter((l) => (l.serialDeltas?.length ?? 0) > 0)
          .map((l) => ({
            itemId: l.itemId,
            serialIds: (l.serialDeltas ?? []).map((d) => d.serialId),
            at: null,
            allowedStatuses: ['in_stock', 'reserved', 'quarantine'],
          })),
      );
      await this.lockCosts(
        tx,
        scope,
        fresh.map((l) => l.itemId),
      );
      await this.addLate(tx, scope, doc, stored, fresh);
      fresh = fresh.filter((l) => !stored.has(keyOf(l)));
      const pools = await this.readPools(
        tx,
        scope,
        fresh.map((l) => l.itemId),
      );
      for (const line of fresh) {
        const pool = pools.get(line.itemId) ?? { quantity: new Dec(0), valueNpr: new Dec(0) };
        if (pool.quantity.isZero()) throw programmingError('a revaluation needs stock on hand');
        const next = applyToPool(pool, new Dec(0), new Dec(line.deltaNpr));
        const row = await this.insertMovement(tx, scope, actor, doc, {
          itemId: line.itemId,
          warehouseId: null,
          locationId: null,
          batchId: null,
          movementType: 'revaluation',
          quantity: '0',
          valueNpr: line.deltaNpr,
          sourceLineId: line.sourceLineId,
          reversesMovementId: line.reversesMovementId ?? null,
        });
        if (line.serialDeltas && line.serialDeltas.length > 0) {
          await this.serials.adjustCost(tx, scope, actor, line.serialDeltas);
        }
        pools.set(line.itemId, next);
        posted.set(line, this.toPosted(row, this.item(items, line.itemId), []));
      }
    }
    return moving.map(
      (l) =>
        posted.get(l) ??
        this.toPosted(this.stored(stored, keyOf(l)), this.item(items, l.itemId), []),
    );
  }

  async reserve(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    source: { sourceType: 'delivery_order'; sourceId: string },
    lines: StockReserveLine[],
  ): Promise<void> {
    this.assertUser(actor);
    if (lines.length === 0) return;
    for (const line of lines) {
      this.checkNumber(line.quantity, QuantityString, 'the quantity must be a positive decimal');
    }
    const items = await this.loadItems(
      tx,
      scope,
      lines.map((l) => l.itemId),
    );
    await this.loadLocations(
      tx,
      scope,
      lines.map((l) => l.place),
    );
    for (const line of lines) {
      this.checkTracking(
        this.item(items, line.itemId),
        line.quantity,
        line.serialIds?.length ?? 0,
        line.place.batchId,
      );
    }
    this.assertDistinct(
      lines.map((l) => l.sourceLineId),
      'a reservation line is listed twice',
    );
    this.assertDistinct(
      lines.flatMap((l) => l.serialIds ?? []),
      'a serial unit is listed twice',
    );
    const open = await this.openReservations(
      tx,
      scope,
      source.sourceType,
      lines.map((l) => l.sourceLineId),
    );
    const fresh: StockReserveLine[] = [];
    for (const line of lines) {
      const held = open.find((r) => r.sourceLineId === line.sourceLineId);
      if (!held) {
        fresh.push(line);
        continue;
      }
      const same =
        held.sourceId === source.sourceId &&
        held.itemId === line.itemId &&
        new Dec(held.quantity).equals(line.quantity) &&
        held.locationId === line.place.locationId &&
        held.batchId === line.place.batchId;
      if (!same) {
        throw new ConflictException({
          code: 'conflict',
          message: 'This line is already reserved.',
        });
      }
    }
    if (fresh.length === 0) return;
    const keys = fresh.map((l) => placeKey(l.itemId, l.place));
    await this.lockBalances(tx, scope, keys);
    await this.lockSerials(
      tx,
      scope,
      actor,
      fresh
        .filter((l) => (l.serialIds?.length ?? 0) > 0)
        .map((l) => ({ itemId: l.itemId, serialIds: l.serialIds ?? [], at: l.place })),
    );
    const balances = await this.readBalances(tx, scope, keys);
    const document: SerialDocumentRef = {
      documentType: 'delivery_order',
      documentId: source.sourceId,
    };
    for (const line of fresh) {
      const item = this.item(items, line.itemId);
      const key = balanceKeyOf(placeKey(line.itemId, line.place));
      const balance = balances.get(key) ?? { quantity: new Dec(0), reserved: new Dec(0) };
      const available = balance.quantity.minus(balance.reserved);
      const quantity = new Dec(line.quantity);
      if (available.lessThan(quantity)) {
        throw stockInsufficient(item.code, available.toString(), line.quantity);
      }
      await this.mapShort(
        async () =>
          await tx.insert(stockReservations).values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            sourceType: source.sourceType,
            sourceId: source.sourceId,
            sourceLineId: line.sourceLineId,
            itemId: line.itemId,
            warehouseId: line.place.warehouseId,
            locationId: line.place.locationId,
            batchId: line.place.batchId,
            quantity: line.quantity,
            reservedBy: actor.id,
          }),
      );
      balances.set(key, { quantity: balance.quantity, reserved: balance.reserved.plus(quantity) });
      if (item.tracking === 'serial') {
        await this.serials.change(tx, scope, actor, {
          itemId: line.itemId,
          serialIds: line.serialIds ?? [],
          toStatus: 'reserved',
          place: line.place,
          movementId: null,
          document,
        });
      }
    }
  }

  async release(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    source: { sourceType: 'delivery_order'; sourceId: string },
    lines: StockReleaseLine[],
  ): Promise<void> {
    this.assertUser(actor);
    if (lines.length === 0) return;
    let open = (
      await this.openReservations(
        tx,
        scope,
        source.sourceType,
        lines.map((l) => l.sourceLineId),
      )
    ).filter((r) => r.sourceId === source.sourceId);
    if (open.length === 0) return;
    const items = await this.loadItems(
      tx,
      scope,
      open.map((r) => r.itemId),
    );
    this.assertDistinct(
      lines.flatMap((l) => l.serialIds ?? []),
      'a serial unit is listed twice',
    );
    for (const line of lines) {
      const held = open.find((r) => r.sourceLineId === line.sourceLineId);
      if (!held) continue;
      // The reservation holds no serial list, so the caller names the reserved units; all of them go back.
      this.checkTracking(
        this.item(items, held.itemId),
        held.quantity,
        line.serialIds?.length ?? 0,
        held.batchId,
      );
    }
    await this.lockBalances(
      tx,
      scope,
      open.map((r) => ({ itemId: r.itemId, locationId: r.locationId, batchId: r.batchId })),
    );
    // A concurrent release may have completed while we were waiting. Only release the original
    // reservations that are still open under the balance locks.
    const lockedIds = new Set(open.map((reservation) => reservation.id));
    open = (
      await this.openReservations(
        tx,
        scope,
        source.sourceType,
        lines.map((l) => l.sourceLineId),
      )
    ).filter((reservation) => lockedIds.has(reservation.id));
    if (open.length === 0) return;
    const withSerials = lines.flatMap((line) => {
      const held = open.find((r) => r.sourceLineId === line.sourceLineId);
      return held && (line.serialIds?.length ?? 0) > 0
        ? [{ held, serialIds: line.serialIds ?? [] }]
        : [];
    });
    const placeOf = (r: (typeof open)[number]): StockPlace => ({
      warehouseId: r.warehouseId,
      locationId: r.locationId,
      batchId: r.batchId,
    });
    await this.lockSerials(
      tx,
      scope,
      actor,
      withSerials.map(({ held, serialIds }) => ({
        itemId: held.itemId,
        serialIds,
        at: placeOf(held),
        allowedStatuses: ['reserved'],
      })),
    );
    await tx
      .update(stockReservations)
      .set({ releasedAt: new Date() })
      .where(
        and(
          eq(stockReservations.tenantId, scope.tenantId),
          eq(stockReservations.organizationId, scope.organizationId),
          inArray(
            stockReservations.id,
            open.map((r) => r.id),
          ),
          isNull(stockReservations.releasedAt),
        ),
      );
    for (const { held, serialIds } of withSerials) {
      await this.serials.change(tx, scope, actor, {
        itemId: held.itemId,
        serialIds,
        toStatus: 'in_stock',
        place: placeOf(held),
        movementId: null,
        document: { documentType: 'delivery_order', documentId: source.sourceId },
      });
    }
  }

  async coverage(tx: DbTransaction, scope: TxScope, itemIds: string[]): Promise<StockCoverage[]> {
    if (itemIds.length === 0) return [];
    const pools = await this.readPools(tx, scope, itemIds);
    return itemIds.map((itemId) => {
      const pool = pools.get(itemId);
      return {
        itemId,
        onHand: (pool?.quantity ?? new Dec(0)).toFixed(4),
        poolValueNpr: (pool?.valueNpr ?? new Dec(0)).toFixed(2),
      };
    });
  }

  // -------------------------------------------------------------------------------------------

  private assertUser(actor: Actor): void {
    if (actor.kind !== 'user') throw programmingError('a stock movement needs a user actor');
  }

  private assertDate(doc: StockDocumentRef): void {
    if (doc.occurredOn > kathmanduDay(new Date())) {
      throw new UnprocessableEntityException({
        code: 'stock_date_in_future',
        message: `The stock date ${doc.occurredOn} is after today.`,
      });
    }
  }

  private checkNumber(value: string, schema: ZodType, what: string): void {
    if (!schema.safeParse(value).success) throw programmingError(what);
  }

  /** A movement key or serial unit once per call: a second copy would post, or change a unit, twice. */
  private assertDistinct(values: readonly string[], what: string): void {
    if (new Set(values.map((v) => v.toLowerCase())).size !== values.length) {
      throw programmingError(what);
    }
  }

  /** New stock only arrives at an active location of an active warehouse. Stored movements are not checked. */
  private assertOpen(
    locations: ReadonlyMap<string, StockLocation>,
    places: readonly StockPlace[],
  ): void {
    for (const place of places) {
      if (!this.location(locations, place.locationId).open) {
        throw new ConflictException({
          code: 'invalid_transition',
          message: 'This location or its warehouse is retired.',
        });
      }
    }
  }

  /**
   * Movements of these lines that another call stored while this one waited for its locks. Read again under the
   * locks, so a concurrent repeat returns the stored rows instead of checking stock or changing serials twice.
   */
  private async addLate(
    tx: DbTransaction,
    scope: TxScope,
    doc: StockDocumentRef,
    stored: Map<string, MovementRow>,
    fresh: readonly { sourceLineId: string }[],
  ): Promise<void> {
    const late = await this.existingMovements(
      tx,
      scope,
      doc,
      fresh.map((l) => l.sourceLineId),
    );
    for (const [key, row] of late) stored.set(key, row);
  }

  private async loadItems(
    tx: DbTransaction,
    scope: TxScope,
    itemIds: readonly string[],
  ): Promise<Map<string, StockItem>> {
    const ids = [...new Set(itemIds)];
    const rows = await tx
      .select({
        id: catalogItems.id,
        code: catalogItems.code,
        name: catalogItems.name,
        itemType: catalogItems.itemType,
        tracking: catalogItems.tracking,
        categoryId: catalogItems.categoryId,
      })
      .from(catalogItems)
      .where(and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, ids)));
    const found = new Map<string, StockItem>();
    for (const row of rows) {
      if (row.itemType !== 'stock') {
        throw new UnprocessableEntityException({
          code: 'item_not_stock',
          message: `${row.code} ${row.name} is not a stock item.`,
        });
      }
      // catalog_items_stock_category_check: a stock item always has a category.
      if (row.categoryId === null) throw programmingError(`${row.code} has no category`);
      found.set(row.id, { ...row, categoryId: row.categoryId });
    }
    if (ids.some((id) => !found.has(id))) throw itemNotFound();
    return found;
  }

  private async loadLocations(
    tx: DbTransaction,
    scope: TxScope,
    places: readonly StockPlace[],
  ): Promise<Map<string, StockLocation>> {
    const rows = await tx
      .select({
        id: warehouseLocations.id,
        warehouseId: warehouseLocations.warehouseId,
        kind: warehouseLocations.kind,
        open: sql<boolean>`(${warehouseLocations.status} = 'active' AND ${warehouses.status} = 'active')`,
      })
      .from(warehouseLocations)
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.tenantId, warehouseLocations.tenantId),
          eq(warehouses.id, warehouseLocations.warehouseId),
        ),
      )
      .where(
        and(
          eq(warehouseLocations.tenantId, scope.tenantId),
          eq(warehouseLocations.organizationId, scope.organizationId),
          inArray(warehouseLocations.id, [...new Set(places.map((p) => p.locationId))]),
        ),
      );
    const found = new Map(rows.map((r) => [r.id, r]));
    for (const place of places) {
      if (found.get(place.locationId)?.warehouseId !== place.warehouseId) throw locationNotFound();
    }
    return found;
  }

  private checkTracking(
    item: StockItem,
    quantity: string,
    serialCount: number,
    batchId: string | null,
  ): void {
    if (item.tracking === 'serial') {
      const q = new Dec(quantity);
      if (!q.isInteger() || !q.equals(serialCount)) {
        throw new UnprocessableEntityException({
          code: 'serials_required',
          message: `${item.code} needs one serial number per unit.`,
        });
      }
    } else if (serialCount > 0) {
      throw new UnprocessableEntityException({
        code: 'serials_required',
        message: `${item.code} does not track serial numbers.`,
      });
    }
    if (item.tracking === 'batch' && batchId === null) {
      throw new UnprocessableEntityException({
        code: 'batch_required',
        message: `${item.code} needs a batch.`,
      });
    }
    if (item.tracking !== 'batch' && batchId !== null) {
      throw new UnprocessableEntityException({
        code: 'batch_required',
        message: `${item.code} does not track batches.`,
      });
    }
  }

  private async lockBalances(
    tx: DbTransaction,
    scope: TxScope,
    keys: readonly BalanceLockKey[],
  ): Promise<void> {
    for (const key of sortBalanceKeys(keys)) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${stockBalanceLockKey(scope, key)}::text, 0))`,
      );
    }
  }

  private async lockCosts(
    tx: DbTransaction,
    scope: TxScope,
    itemIds: readonly string[],
  ): Promise<void> {
    const ids = [...new Set(itemIds.map((id) => id.toLowerCase()))].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const id of ids) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${stockItemCostLockKey(scope, id)}::text, 0))`,
      );
    }
  }

  private async lockSerials(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    lines: readonly SerialLockInput[],
  ): Promise<Map<string, SerialUnit>> {
    const units = new Map<string, SerialUnit>();
    const ordered = [...lines].sort((a, b) => {
      const left = a.itemId.toLowerCase();
      const right = b.itemId.toLowerCase();
      return left < right ? -1 : left > right ? 1 : 0;
    });
    for (const line of ordered) {
      for (const unit of await this.serials.lockUnits(tx, scope, actor, line)) {
        units.set(unit.serialId, unit);
      }
    }
    return units;
  }

  private async readBalances(
    tx: DbTransaction,
    scope: TxScope,
    keys: readonly BalanceLockKey[],
  ): Promise<Map<string, Balance>> {
    const rows = await tx
      .select({
        itemId: stockBalances.itemId,
        locationId: stockBalances.locationId,
        batchId: stockBalances.batchId,
        quantity: stockBalances.quantity,
        reserved: stockBalances.reserved,
      })
      .from(stockBalances)
      .where(
        and(
          eq(stockBalances.tenantId, scope.tenantId),
          eq(stockBalances.organizationId, scope.organizationId),
          inArray(stockBalances.itemId, [...new Set(keys.map((k) => k.itemId))]),
          inArray(stockBalances.locationId, [...new Set(keys.map((k) => k.locationId))]),
        ),
      );
    const wanted = new Set(keys.map(balanceKeyOf));
    const found = new Map<string, Balance>();
    for (const row of rows) {
      const key = balanceKeyOf(row);
      if (!wanted.has(key)) continue;
      found.set(key, { quantity: new Dec(row.quantity), reserved: new Dec(row.reserved) });
    }
    return found;
  }

  private async readPools(
    tx: DbTransaction,
    scope: TxScope,
    itemIds: readonly string[],
  ): Promise<Map<string, CostPool>> {
    const rows = await tx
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
          inArray(stockItemCosts.itemId, [...new Set(itemIds)]),
        ),
      );
    return new Map(
      rows.map((r) => [r.itemId, { quantity: new Dec(r.quantity), valueNpr: new Dec(r.valueNpr) }]),
    );
  }

  private async existingMovements(
    tx: DbTransaction,
    scope: TxScope,
    doc: StockDocumentRef,
    sourceLineIds: readonly string[],
  ): Promise<Map<string, MovementRow>> {
    const rows = await tx
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.tenantId, scope.tenantId),
          eq(stockMovements.organizationId, scope.organizationId),
          eq(stockMovements.sourceType, doc.sourceType),
          inArray(stockMovements.sourceLineId, [...new Set(sourceLineIds)]),
        ),
      );
    return new Map(rows.map((r) => [movementKey(r), r]));
  }

  private async openReservations(
    tx: DbTransaction,
    scope: TxScope,
    sourceType: 'delivery_order',
    sourceLineIds: readonly string[],
  ) {
    return await tx
      .select()
      .from(stockReservations)
      .where(
        and(
          eq(stockReservations.tenantId, scope.tenantId),
          eq(stockReservations.organizationId, scope.organizationId),
          eq(stockReservations.sourceType, sourceType),
          inArray(stockReservations.sourceLineId, [...new Set(sourceLineIds)]),
          isNull(stockReservations.releasedAt),
        ),
      );
  }

  private async insertMovement(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    doc: StockDocumentRef,
    row: MovementInsert,
  ): Promise<MovementRow> {
    const [inserted] = await tx
      .insert(stockMovements)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        ...row,
        occurredOn: doc.occurredOn,
        sourceType: doc.sourceType,
        sourceId: doc.sourceId,
        createdBy: actor.id,
      })
      .onConflictDoNothing()
      .returning();
    // Repeats were filtered under the locks (addLate), so a conflict here is a writer that skipped them: fail the
    // transaction rather than apply this call's serial and pool changes to another call's movement.
    if (!inserted)
      throw programmingError('the movement was stored by a writer outside the stock locks');
    return inserted;
  }

  private async mapShort<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (isStockShortError(error)) {
        throw new ConflictException({
          code: 'stock_insufficient',
          message: 'Not enough stock for this movement.',
        });
      }
      throw error;
    }
  }

  private toPosted(row: MovementRow, item: StockItem, serials: SerialUnit[]): PostedMovement {
    return {
      movementId: row.id,
      sourceLineId: row.sourceLineId,
      movementType: row.movementType,
      itemId: row.itemId,
      categoryId: item.categoryId,
      quantity: row.quantity,
      valueNpr: row.valueNpr,
      serials,
    };
  }

  private item(items: ReadonlyMap<string, StockItem>, id: string): StockItem {
    const item = items.get(id);
    if (!item) throw itemNotFound();
    return item;
  }

  private location(locations: ReadonlyMap<string, StockLocation>, id: string): StockLocation {
    const location = locations.get(id);
    if (!location) throw locationNotFound();
    return location;
  }

  private unit(units: ReadonlyMap<string, SerialUnit>, id: string): SerialUnit {
    const unit = units.get(id);
    if (!unit) throw programmingError(`serial unit ${id} was not locked`);
    return unit;
  }

  private stored(stored: ReadonlyMap<string, MovementRow>, key: string): MovementRow {
    const row = stored.get(key);
    if (!row) throw programmingError('a stored movement cannot be read');
    return row;
  }
}
