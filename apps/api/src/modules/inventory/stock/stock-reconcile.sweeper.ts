// Daily stock reconcile (P7 unit S22; names/supply/api.md section 7). For every entity that holds stock rows it
// compares the stored balances, reservations and cost pools with the sums of their movements and reservations. A
// mismatch is audited and the Founder gets one notice per entity and day. Nothing is repaired here.
import { stockBalances, stockItemCosts, stockMovements, stockReservations } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, eq, isNull, ne, notInArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { READ_ONLY, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { kathmanduDay } from '../../quotations/reference/reference.types';
import { BALANCE_AUDIT_ENTITY } from './stock.rules';

export const STOCK_RECONCILE_QUEUE = 'inventory.reconcile';
export const STOCK_RECONCILE_SWEEP_JOB = 'inventory.reconcile.sweep';
/** The audit log shows `system:inventory-reconcile`. */
export const STOCK_RECONCILE_JOB_PREFIX = 'inventory-reconcile';
/** Every day at 06:30 Nepal time. */
export const STOCK_RECONCILE_CRON = '30 6 * * *';
export const STOCK_RECONCILE_TZ = 'Asia/Kathmandu';

export interface StockReconcileResult {
  entities: number;
  mismatches: number;
  /** Entities whose check threw, plus tenants whose entity list could not be read. */
  failed: number;
}
export interface StockMismatch {
  kind: 'quantity' | 'reserved' | 'cost_quantity' | 'cost_value';
  entityId: string;
  itemId: string;
  locationId: string | null;
  expected: string;
  found: string;
}

const keyOf = (r: { itemId: string; locationId: string; batchId: string | null }): string =>
  `${r.itemId}|${r.locationId}|${r.batchId ?? '-'}`;
const sumOf = (column: typeof stockMovements.quantity | typeof stockMovements.valueNpr) =>
  sql<string>`coalesce(sum(${column}), 0)`;

@Injectable()
export class StockReconcileSweeper {
  private readonly logger = new Logger(StockReconcileSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  async sweep(now: Date = new Date()): Promise<StockReconcileResult> {
    const day = kathmanduDay(now);
    const result: StockReconcileResult = { entities: 0, mismatches: 0, failed: 0 };
    const tenants = await this.tenants.forEachTenant(
      STOCK_RECONCILE_JOB_PREFIX,
      async (scope, actor) => {
        const entityIds = await this.tenants.runInTenant(
          scope,
          actor,
          async (tx) => {
            const fromCosts = await tx
              .selectDistinct({ organizationId: stockItemCosts.organizationId })
              .from(stockItemCosts)
              .where(eq(stockItemCosts.tenantId, scope.tenantId));
            const fromBalances = await tx
              .selectDistinct({ organizationId: stockBalances.organizationId })
              .from(stockBalances)
              .where(eq(stockBalances.tenantId, scope.tenantId));
            // The ledger tables too: an entity whose stored rows are all gone must still be checked.
            const fromMovements = await tx
              .selectDistinct({ organizationId: stockMovements.organizationId })
              .from(stockMovements)
              .where(eq(stockMovements.tenantId, scope.tenantId));
            const fromReservations = await tx
              .selectDistinct({ organizationId: stockReservations.organizationId })
              .from(stockReservations)
              .where(
                and(
                  eq(stockReservations.tenantId, scope.tenantId),
                  isNull(stockReservations.releasedAt),
                ),
              );
            const all = [...fromCosts, ...fromBalances, ...fromMovements, ...fromReservations];
            return [...new Set(all.map((r) => r.organizationId))].sort();
          },
          READ_ONLY,
        );
        for (const organizationId of entityIds) {
          const entity = { tenantId: scope.tenantId, organizationId };
          try {
            const found = await this.tenants.runInTenant(entity, actor, (tx) =>
              this.reconcileEntity(tx, entity, day),
            );
            result.entities += 1;
            result.mismatches += found.length;
          } catch (error) {
            result.failed += 1;
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(`inventory-reconcile: entity ${organizationId} failed: ${message}`);
          }
        }
      },
    );
    result.failed += tenants.failed.length;
    return result;
  }

  async reconcileEntity(tx: DbTransaction, scope: TxScope, day: string): Promise<StockMismatch[]> {
    const mismatches = [
      ...(await this.balanceMismatches(tx, scope)),
      ...(await this.costMismatches(tx, scope)),
    ];
    for (const m of mismatches) {
      await this.audit.record(tx, {
        action: 'inventory.stock.reconcile_mismatch',
        entityType: BALANCE_AUDIT_ENTITY,
        entityId: m.entityId,
        meta: {
          itemId: m.itemId,
          locationId: m.locationId,
          expected: m.expected,
          found: m.found,
          kind: m.kind,
        },
      });
    }
    if (mismatches.length > 0) {
      await this.notify.notifyRole(tx, 'founder', {
        title: 'Stock totals do not match',
        body: `The daily check found ${mismatches.length} stock lines that do not match their movements.`,
        link: '/inventory/stock',
        dedupeKey: `inventory.reconcile:${scope.organizationId}:${day}`,
      });
    }
    return mismatches;
  }

  /** Quantity and reserved per item, location and batch, against movements and open reservations. */
  private async balanceMismatches(tx: DbTransaction, scope: TxScope): Promise<StockMismatch[]> {
    const balances = await tx
      .select({
        id: stockBalances.id,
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
        ),
      );
    const moved = await tx
      .select({
        itemId: stockMovements.itemId,
        locationId: stockMovements.locationId,
        batchId: stockMovements.batchId,
        total: sumOf(stockMovements.quantity),
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.tenantId, scope.tenantId),
          eq(stockMovements.organizationId, scope.organizationId),
          ne(stockMovements.movementType, 'revaluation'),
        ),
      )
      .groupBy(stockMovements.itemId, stockMovements.locationId, stockMovements.batchId);
    const held = await tx
      .select({
        itemId: stockReservations.itemId,
        locationId: stockReservations.locationId,
        batchId: stockReservations.batchId,
        total: sql<string>`coalesce(sum(${stockReservations.quantity}), 0)`,
      })
      .from(stockReservations)
      .where(
        and(
          eq(stockReservations.tenantId, scope.tenantId),
          eq(stockReservations.organizationId, scope.organizationId),
          isNull(stockReservations.releasedAt),
        ),
      )
      .groupBy(stockReservations.itemId, stockReservations.locationId, stockReservations.batchId);

    const stored = new Map(balances.map((b) => [keyOf(b), b]));
    const movedBy = new Map<string, { itemId: string; locationId: string; total: string }>();
    for (const m of moved) {
      // Only revaluations have no place, and they are filtered out above.
      if (m.locationId !== null)
        movedBy.set(keyOf({ ...m, locationId: m.locationId }), { ...m, locationId: m.locationId });
    }
    const heldBy = new Map(held.map((h) => [keyOf(h), h]));
    const out: StockMismatch[] = [];
    for (const key of new Set([...stored.keys(), ...movedBy.keys()])) {
      const balance = stored.get(key);
      const movement = movedBy.get(key);
      const expected = new Dec(movement?.total ?? 0);
      const found = new Dec(balance?.quantity ?? 0);
      if (!expected.equals(found)) {
        const itemId = balance?.itemId ?? movement?.itemId ?? '';
        out.push({
          kind: 'quantity',
          entityId: balance?.id ?? itemId,
          itemId,
          locationId: balance?.locationId ?? movement?.locationId ?? null,
          expected: expected.toFixed(4),
          found: found.toFixed(4),
        });
      }
    }
    for (const key of new Set([...stored.keys(), ...heldBy.keys()])) {
      const balance = stored.get(key);
      const reservation = heldBy.get(key);
      const expected = new Dec(reservation?.total ?? 0);
      const found = new Dec(balance?.reserved ?? 0);
      if (!expected.equals(found)) {
        const itemId = balance?.itemId ?? reservation?.itemId ?? '';
        out.push({
          kind: 'reserved',
          entityId: balance?.id ?? itemId,
          itemId,
          locationId: balance?.locationId ?? reservation?.locationId ?? null,
          expected: expected.toFixed(4),
          found: found.toFixed(4),
        });
      }
    }
    return out;
  }

  /** Each cost pool's quantity and value against the sums of its item's movements; transfers leave the pool alone. */
  private async costMismatches(tx: DbTransaction, scope: TxScope): Promise<StockMismatch[]> {
    const pools = await tx
      .select({
        id: stockItemCosts.id,
        itemId: stockItemCosts.itemId,
        quantity: stockItemCosts.quantity,
        valueNpr: stockItemCosts.valueNpr,
      })
      .from(stockItemCosts)
      .where(
        and(
          eq(stockItemCosts.tenantId, scope.tenantId),
          eq(stockItemCosts.organizationId, scope.organizationId),
        ),
      );
    const moved = await tx
      .select({
        itemId: stockMovements.itemId,
        quantity: sumOf(stockMovements.quantity),
        valueNpr: sumOf(stockMovements.valueNpr),
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.tenantId, scope.tenantId),
          eq(stockMovements.organizationId, scope.organizationId),
          notInArray(stockMovements.movementType, ['transfer_out', 'transfer_in']),
        ),
      )
      .groupBy(stockMovements.itemId);
    const stored = new Map(pools.map((p) => [p.itemId, p]));
    const movedBy = new Map(moved.map((m) => [m.itemId, m]));
    const out: StockMismatch[] = [];
    for (const itemId of new Set([...stored.keys(), ...movedBy.keys()])) {
      const pool = stored.get(itemId);
      const movement = movedBy.get(itemId);
      const pairs: [StockMismatch['kind'], Dec, Dec, number][] = [
        ['cost_quantity', new Dec(movement?.quantity ?? 0), new Dec(pool?.quantity ?? 0), 4],
        ['cost_value', new Dec(movement?.valueNpr ?? 0), new Dec(pool?.valueNpr ?? 0), 2],
      ];
      for (const [kind, expected, found, digits] of pairs) {
        if (expected.equals(found)) continue;
        out.push({
          kind,
          entityId: pool?.id ?? itemId,
          itemId,
          locationId: null,
          expected: expected.toFixed(digits),
          found: found.toFixed(digits),
        });
      }
    }
    return out;
  }
}

@Processor(STOCK_RECONCILE_QUEUE)
export class StockReconcileProcessor extends WorkerHost {
  constructor(private readonly sweeper: StockReconcileSweeper) {
    super();
  }

  async process(job: Job): Promise<StockReconcileResult> {
    if (job.name !== STOCK_RECONCILE_SWEEP_JOB) {
      throw new Error(`Unknown stock reconcile job: ${job.name}`);
    }
    const result = await this.sweeper.sweep();
    // R-80: a failed tenant or entity fails the job, so BullMQ records it instead of a silent success.
    if (result.failed > 0) {
      throw new Error(
        `${STOCK_RECONCILE_SWEEP_JOB}: ${result.failed} tenant or entity run(s) failed`,
      );
    }
    return result;
  }
}

/** Registers the daily check. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class StockReconcileScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(STOCK_RECONCILE_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      STOCK_RECONCILE_SWEEP_JOB,
      { pattern: STOCK_RECONCILE_CRON, tz: STOCK_RECONCILE_TZ },
      { name: STOCK_RECONCILE_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
