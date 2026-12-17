import type {
  CreateStockTransferBody,
  DispatchStockTransferBody,
  ListStockTransfersQuery,
  ReceiveStockTransferBody,
  StockTransferLineBody,
  StockTransferListItem,
  StockTransferVersionBody,
  StockTransferView,
  UpdateStockTransferBody,
} from '@bos/contracts';
import {
  scoped,
  stockMovements,
  stockTransferLines,
  stockTransferSerials,
  stockTransfers,
  warehouseLocations,
  warehouses,
} from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { runIdempotentCommand } from '../_shared/command';
import { lockVersionedRow } from '../_shared/lock';
import { assertLineBijection, loadActiveStockItems } from '../_shared/queries';
import { StockLedgerService } from '../stock/stock-ledger.service';
import {
  fromLocationProblem,
  invalidTransition,
  notFound,
  STOCK_TRANSFER_AUDIT_ENTITY,
  STOCK_TRANSFER_SERIES,
  toLocationProblem,
  unprocessable,
} from './stock-transfer.rules';
import { StockTransfersCaller } from './stock-transfers.caller';
import { listStockTransfers, loadStockTransferView } from './stock-transfers.read';

@Injectable()
export class StockTransfersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockTransfersCaller,
    private readonly stock: StockLedgerService,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
  ) {}

  list(query: ListStockTransfersQuery): Promise<{ rows: StockTransferListItem[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => await listStockTransfers(tx, scope, query),
      READ_ONLY,
    );
  }

  get(id: string): Promise<StockTransferView> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => await this.view(tx, scope, id), READ_ONLY);
  }

  create(body: CreateStockTransferBody, key: string): Promise<StockTransferView> {
    return this.command('inventory.transfer.create', key, null, body, 201, async (tx, scope) => {
      const { actor } = this.caller.current();
      const wh = await this.loadWarehouses(tx, scope, body.fromWarehouseId, body.toWarehouseId);
      await this.checkLines(tx, scope, wh, body.lines);
      const [row] = await tx
        .insert(stockTransfers)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          fromWarehouseId: body.fromWarehouseId,
          toWarehouseId: body.toWarehouseId,
          note: body.note ?? null,
          createdBy: actor.id,
        })
        .returning();
      if (!row) throw new Error('stock transfer: insert returned no row');
      await this.writeLines(tx, scope, row.id, body.lines);
      return this.view(tx, scope, row.id);
    });
  }

  update(id: string, body: UpdateStockTransferBody, key: string): Promise<StockTransferView> {
    return this.command('inventory.transfer.update', key, id, body, 200, async (tx, scope) => {
      const row = await this.lockTransfer(tx, scope, id, body.expectedVersion);
      if (row.status !== 'draft') {
        throw invalidTransition('Only a draft transfer can be changed.');
      }
      const fromWarehouseId = body.fromWarehouseId ?? row.fromWarehouseId;
      const toWarehouseId = body.toWarehouseId ?? row.toWarehouseId;
      const wh = await this.loadWarehouses(tx, scope, fromWarehouseId, toWarehouseId);
      const stored = await this.storedLines(tx, scope, id);
      const lines =
        body.lines ??
        stored.lines.map((line) => ({
          itemId: line.itemId,
          fromLocationId: line.fromLocationId,
          toLocationId: line.toLocationId ?? undefined,
          batchId: line.batchId ?? undefined,
          quantity: line.quantity,
          serialIds: stored.serials.get(line.id),
        }));
      await this.checkLines(tx, scope, wh, lines);

      if (body.lines !== undefined) {
        const lineIds = stored.lines.map((line) => line.id);
        if (lineIds.length > 0) {
          await tx
            .delete(stockTransferSerials)
            .where(
              and(
                eq(stockTransferSerials.tenantId, scope.tenantId),
                eq(stockTransferSerials.organizationId, scope.organizationId),
                inArray(stockTransferSerials.stockTransferLineId, lineIds),
              ),
            );
          await tx
            .delete(stockTransferLines)
            .where(
              and(
                eq(stockTransferLines.tenantId, scope.tenantId),
                eq(stockTransferLines.organizationId, scope.organizationId),
                eq(stockTransferLines.stockTransferId, id),
              ),
            );
        }
        await this.writeLines(tx, scope, id, body.lines);
      }

      const patch = {
        ...(body.fromWarehouseId === undefined ? {} : { fromWarehouseId: body.fromWarehouseId }),
        ...(body.toWarehouseId === undefined ? {} : { toWarehouseId: body.toWarehouseId }),
        ...(body.note === undefined ? {} : { note: body.note }),
        updatedAt: new Date(),
      };
      await updateVersioned(tx, stockTransfers, id, body.expectedVersion, patch);
      return this.view(tx, scope, id);
    });
  }

  dispatch(id: string, body: DispatchStockTransferBody, key: string): Promise<StockTransferView> {
    return this.command('inventory.transfer.dispatch', key, id, body, 200, async (tx, scope) => {
      const { actor } = this.caller.current();
      const row = await this.lockTransfer(tx, scope, id, body.expectedVersion);
      if (row.status !== 'draft') {
        throw invalidTransition('Only a draft transfer can be changed.');
      }
      const wh = await this.loadWarehouses(tx, scope, row.fromWarehouseId, row.toWarehouseId);
      const { lines, serials } = await this.storedLines(tx, scope, id);
      const checkedLines: StockTransferLineBody[] = lines.map((line) => ({
        itemId: line.itemId,
        fromLocationId: line.fromLocationId,
        toLocationId: line.toLocationId ?? undefined,
        batchId: line.batchId ?? undefined,
        quantity: line.quantity,
        serialIds: serials.get(line.id),
      }));
      await this.checkLines(tx, scope, wh, checkedLines);
      const oneStep = row.fromWarehouseId === row.toWarehouseId;
      let transitId: string | null = null;
      if (oneStep) {
        if (lines.some((line) => line.toLocationId === null)) {
          throw unprocessable('Choose a to location for every line.');
        }
      } else {
        transitId = await this.transitOf(tx, scope, row.toWarehouseId);
      }
      await this.stock.move(
        tx,
        scope,
        actor,
        { sourceType: 'stock_transfer', sourceId: id, occurredOn: body.dispatchedOn },
        lines.map((line) => {
          const serialIds = serials.get(line.id);
          return {
            sourceLineId: line.id,
            itemId: line.itemId,
            from: {
              warehouseId: row.fromWarehouseId,
              locationId: line.fromLocationId,
              batchId: line.batchId,
            },
            to: {
              warehouseId: row.toWarehouseId,
              locationId: oneStep ? line.toLocationId! : transitId!,
              batchId: line.batchId,
            },
            quantity: line.quantity,
            ...(serialIds === undefined ? {} : { serialIds }),
          };
        }),
      );
      const number = await this.numbering.issue(tx, STOCK_TRANSFER_SERIES, new Date());
      const now = new Date();
      await updateVersioned(tx, stockTransfers, id, body.expectedVersion, {
        status: oneStep ? 'received' : 'dispatched',
        dispatchedOn: body.dispatchedOn,
        dispatchedAt: now,
        dispatchedBy: actor.id,
        ...(oneStep
          ? { receivedOn: body.dispatchedOn, receivedAt: now, receivedBy: actor.id }
          : {}),
        number: number.number,
        numberSeq: number.seq,
        fiscalYear: number.fiscalYear,
        updatedAt: now,
      });
      const after = await this.view(tx, scope, id);
      await this.audit.record(tx, {
        action: 'inventory.transfer.dispatched',
        entityType: STOCK_TRANSFER_AUDIT_ENTITY,
        entityId: id,
        after,
        meta: oneStep ? { oneStep: true } : { dispatchedOn: body.dispatchedOn },
      });
      if (oneStep) {
        await this.audit.record(tx, {
          action: 'inventory.transfer.received',
          entityType: STOCK_TRANSFER_AUDIT_ENTITY,
          entityId: id,
          after,
          meta: { oneStep: true },
        });
      }
      return after;
    });
  }

  receive(id: string, body: ReceiveStockTransferBody, key: string): Promise<StockTransferView> {
    return this.command('inventory.transfer.receive', key, id, body, 200, async (tx, scope) => {
      const { actor } = this.caller.current();
      const row = await this.lockTransfer(tx, scope, id, body.expectedVersion);
      if (row.status !== 'dispatched') {
        throw invalidTransition('Only a transfer in transit can be received.');
      }
      if (row.dispatchedOn !== null && body.receivedOn < row.dispatchedOn) {
        throw unprocessable('The receive date cannot be before the dispatch date.');
      }
      const { lines, serials } = await this.storedLines(tx, scope, id);
      assertLineBijection(lines, body.lines);

      const [toWarehouse] = await tx
        .select({ id: warehouses.id, code: warehouses.code })
        .from(warehouses)
        .where(scoped(scope).where(warehouses, eq(warehouses.id, row.toWarehouseId)));
      if (!toWarehouse) throw notFound('Warehouse');

      const locationIds = body.lines.map((line) => line.toLocationId);
      const locations = await tx
        .select({
          id: warehouseLocations.id,
          warehouseId: warehouseLocations.warehouseId,
          kind: warehouseLocations.kind,
        })
        .from(warehouseLocations)
        .where(
          and(
            eq(warehouseLocations.tenantId, scope.tenantId),
            eq(warehouseLocations.organizationId, scope.organizationId),
            inArray(warehouseLocations.id, locationIds),
          ),
        );
      const locationById = new Map(locations.map((location) => [location.id, location]));
      for (const chosen of body.lines) {
        const location = locationById.get(chosen.toLocationId);
        if (!location) throw notFound('Location');
        const problem = toLocationProblem({
          kind: location.kind,
          locationWarehouseId: location.warehouseId,
          toWarehouseId: row.toWarehouseId,
          toWarehouseCode: toWarehouse.code,
        });
        if (problem) throw unprocessable(problem);
      }

      const transitRows = await tx
        .select({
          sourceLineId: stockMovements.sourceLineId,
          locationId: stockMovements.locationId,
        })
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.tenantId, scope.tenantId),
            eq(stockMovements.organizationId, scope.organizationId),
            eq(stockMovements.sourceType, 'stock_transfer'),
            eq(stockMovements.sourceId, id),
            eq(stockMovements.movementType, 'transfer_in'),
          ),
        );
      const transitByLine = new Map(
        transitRows.flatMap((movement) =>
          movement.locationId === null
            ? []
            : [[movement.sourceLineId, movement.locationId] as const],
        ),
      );
      const chosenByLine = new Map(body.lines.map((line) => [line.lineId, line.toLocationId]));
      for (const line of lines) {
        if (!transitByLine.has(line.id)) {
          throw new Error('stock transfer: dispatched line has no transit movement');
        }
      }
      await this.stock.move(
        tx,
        scope,
        actor,
        { sourceType: 'stock_transfer', sourceId: id, occurredOn: body.receivedOn },
        lines.map((line) => {
          const serialIds = serials.get(line.id);
          return {
            sourceLineId: line.id,
            itemId: line.itemId,
            from: {
              warehouseId: row.toWarehouseId,
              locationId: transitByLine.get(line.id)!,
              batchId: line.batchId,
            },
            to: {
              warehouseId: row.toWarehouseId,
              locationId: chosenByLine.get(line.id)!,
              batchId: line.batchId,
            },
            quantity: line.quantity,
            ...(serialIds === undefined ? {} : { serialIds }),
          };
        }),
      );
      for (const line of lines) {
        await tx
          .update(stockTransferLines)
          .set({ toLocationId: chosenByLine.get(line.id)!, updatedAt: new Date() })
          .where(
            and(
              eq(stockTransferLines.tenantId, scope.tenantId),
              eq(stockTransferLines.organizationId, scope.organizationId),
              eq(stockTransferLines.id, line.id),
            ),
          );
      }
      await updateVersioned(tx, stockTransfers, id, body.expectedVersion, {
        status: 'received',
        receivedOn: body.receivedOn,
        receivedAt: new Date(),
        receivedBy: actor.id,
        updatedAt: new Date(),
      });
      const after = await this.view(tx, scope, id);
      await this.audit.record(tx, {
        action: 'inventory.transfer.received',
        entityType: STOCK_TRANSFER_AUDIT_ENTITY,
        entityId: id,
        after,
      });
      return after;
    });
  }

  cancel(id: string, body: StockTransferVersionBody, key: string): Promise<StockTransferView> {
    return this.command('inventory.transfer.cancel', key, id, body, 200, async (tx, scope) => {
      const row = await this.lockTransfer(tx, scope, id, body.expectedVersion);
      if (row.status !== 'draft') {
        throw invalidTransition('Only a draft transfer can be changed.');
      }
      const now = new Date();
      await updateVersioned(tx, stockTransfers, id, body.expectedVersion, {
        status: 'cancelled',
        cancelledAt: now,
        updatedAt: now,
      });
      const after = await this.view(tx, scope, id);
      await this.audit.record(tx, {
        action: 'inventory.transfer.cancelled',
        entityType: STOCK_TRANSFER_AUDIT_ENTITY,
        entityId: id,
        after,
      });
      return after;
    });
  }

  private mayMove(): boolean {
    return can(this.caller.current().principal, 'inventory.stock.move').allowed;
  }

  private view(tx: DbTransaction, scope: TxScope, id: string): Promise<StockTransferView> {
    return loadStockTransferView(tx, scope, id, { mayMove: this.mayMove() });
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope) => Promise<T>,
  ): Promise<T> {
    return runIdempotentCommand(this.db, this.caller, { command, key, id, body, status }, work);
  }

  private lockTransfer(tx: DbTransaction, scope: TxScope, id: string, expectedVersion: number) {
    return lockVersionedRow(tx, stockTransfers, scope, id, {
      expectedVersion,
      notFoundError: () => notFound('Transfer'),
    });
  }

  private async loadWarehouses(tx: DbTransaction, scope: TxScope, fromId: string, toId: string) {
    const rows = await tx
      .select({ id: warehouses.id, code: warehouses.code, status: warehouses.status })
      .from(warehouses)
      .where(
        and(
          eq(warehouses.tenantId, scope.tenantId),
          eq(warehouses.organizationId, scope.organizationId),
          inArray(warehouses.id, [...new Set([fromId, toId])]),
        ),
      );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const from = byId.get(fromId);
    const to = byId.get(toId);
    if (!from || !to) throw notFound('Warehouse');
    if (from.status === 'retired' || to.status === 'retired') {
      throw unprocessable('This warehouse is retired.');
    }
    return { from, to };
  }

  private async checkLines(
    tx: DbTransaction,
    scope: TxScope,
    wh: { from: { id: string; code: string }; to: { id: string; code: string } },
    lines: readonly StockTransferLineBody[],
  ): Promise<void> {
    await loadActiveStockItems(
      tx,
      scope,
      lines.map((line) => line.itemId),
      () => notFound('Item'),
    );

    const locationIds = [
      ...new Set(
        lines.flatMap((line) => [
          line.fromLocationId,
          ...(line.toLocationId ? [line.toLocationId] : []),
        ]),
      ),
    ];
    const locations =
      locationIds.length === 0
        ? []
        : await tx
            .select({
              id: warehouseLocations.id,
              warehouseId: warehouseLocations.warehouseId,
              kind: warehouseLocations.kind,
            })
            .from(warehouseLocations)
            .where(
              and(
                eq(warehouseLocations.tenantId, scope.tenantId),
                eq(warehouseLocations.organizationId, scope.organizationId),
                inArray(warehouseLocations.id, locationIds),
              ),
            );
    const locationById = new Map(locations.map((location) => [location.id, location]));
    for (const line of lines) {
      const from = locationById.get(line.fromLocationId);
      if (!from) throw notFound('Location');
      const fromProblem = fromLocationProblem({
        kind: from.kind,
        locationWarehouseId: from.warehouseId,
        fromWarehouseId: wh.from.id,
        toWarehouseId: wh.to.id,
        fromWarehouseCode: wh.from.code,
      });
      if (fromProblem) throw unprocessable(fromProblem);
      if (line.toLocationId !== undefined) {
        if (line.toLocationId === line.fromLocationId) {
          throw unprocessable('A line cannot move stock to the place it is already in.');
        }
        const to = locationById.get(line.toLocationId);
        if (!to) throw notFound('Location');
        const toProblem = toLocationProblem({
          kind: to.kind,
          locationWarehouseId: to.warehouseId,
          toWarehouseId: wh.to.id,
          toWarehouseCode: wh.to.code,
        });
        if (toProblem) throw unprocessable(toProblem);
      }
    }
  }

  private async writeLines(
    tx: DbTransaction,
    scope: TxScope,
    transferId: string,
    lines: readonly StockTransferLineBody[],
  ): Promise<void> {
    const inserted = await tx
      .insert(stockTransferLines)
      .values(
        lines.map((line, index) => ({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          stockTransferId: transferId,
          lineNo: index + 1,
          itemId: line.itemId,
          fromLocationId: line.fromLocationId,
          toLocationId: line.toLocationId ?? null,
          batchId: line.batchId ?? null,
          quantity: line.quantity,
        })),
      )
      .returning({ id: stockTransferLines.id });
    const serialRows = inserted.flatMap((line, index) =>
      (lines[index]?.serialIds ?? []).map((serialId) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        stockTransferLineId: line.id,
        serialId,
      })),
    );
    if (serialRows.length > 0) await tx.insert(stockTransferSerials).values(serialRows);
  }

  private async storedLines(tx: DbTransaction, scope: TxScope, id: string) {
    const lines = await tx
      .select({
        id: stockTransferLines.id,
        itemId: stockTransferLines.itemId,
        fromLocationId: stockTransferLines.fromLocationId,
        toLocationId: stockTransferLines.toLocationId,
        batchId: stockTransferLines.batchId,
        quantity: stockTransferLines.quantity,
      })
      .from(stockTransferLines)
      .where(
        and(
          eq(stockTransferLines.tenantId, scope.tenantId),
          eq(stockTransferLines.organizationId, scope.organizationId),
          eq(stockTransferLines.stockTransferId, id),
        ),
      );
    const ids = lines.map((line) => line.id);
    const serialRows =
      ids.length === 0
        ? []
        : await tx
            .select({
              lineId: stockTransferSerials.stockTransferLineId,
              serialId: stockTransferSerials.serialId,
            })
            .from(stockTransferSerials)
            .where(
              and(
                eq(stockTransferSerials.tenantId, scope.tenantId),
                eq(stockTransferSerials.organizationId, scope.organizationId),
                inArray(stockTransferSerials.stockTransferLineId, ids),
              ),
            );
    const serials = new Map<string, string[]>();
    for (const row of serialRows) {
      const values = serials.get(row.lineId) ?? [];
      values.push(row.serialId);
      serials.set(row.lineId, values);
    }
    return { lines, serials };
  }

  private async transitOf(tx: DbTransaction, scope: TxScope, warehouseId: string): Promise<string> {
    const [location] = await tx
      .select({ id: warehouseLocations.id })
      .from(warehouseLocations)
      .where(
        and(
          eq(warehouseLocations.tenantId, scope.tenantId),
          eq(warehouseLocations.organizationId, scope.organizationId),
          eq(warehouseLocations.warehouseId, warehouseId),
          eq(warehouseLocations.kind, 'transit'),
          eq(warehouseLocations.status, 'active'),
        ),
      );
    if (!location) throw unprocessable('The destination warehouse has no transit location.');
    return location.id;
  }
}
