// The shared alert evaluator used by the API and worker processes (P7 unit S36).
import { catalogItems, stockReorderAlerts, stockReorderRules, warehouses } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import {
  STOCK_AVAILABILITY_PORT,
  type StockAvailabilityPort,
} from '../ports/stock-availability.port';
import {
  REORDER_LINK,
  REORDER_AUDIT_ALERTS,
  decideAlert,
  quantityText,
  reorderNoticeKey,
} from './reorder.rules';

export interface RuleState {
  ruleId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  warehouseId: string;
  warehouseName: string;
  minQuantity: string;
  active: boolean;
  openAlertId: string | null;
}

export interface EvaluateResult {
  opened: number;
  resolved: number;
}

@Injectable()
export class ReorderAlertWriter {
  constructor(
    @Inject(STOCK_AVAILABILITY_PORT) private readonly availability: StockAvailabilityPort,
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  async loadStates(
    tx: DbTransaction,
    scope: TxScope,
    ruleIds?: readonly string[],
  ): Promise<RuleState[]> {
    const filters = [
      eq(stockReorderRules.tenantId, scope.tenantId),
      eq(stockReorderRules.organizationId, scope.organizationId),
    ];
    if (ruleIds !== undefined) {
      if (ruleIds.length === 0) return [];
      filters.push(inArray(stockReorderRules.id, [...ruleIds]));
    }
    const rows = await tx
      .select({
        ruleId: stockReorderRules.id,
        itemId: stockReorderRules.itemId,
        itemCode: catalogItems.code,
        itemName: catalogItems.name,
        warehouseId: stockReorderRules.warehouseId,
        warehouseName: warehouses.name,
        minQuantity: stockReorderRules.minQuantity,
        active: stockReorderRules.active,
        openAlertId: stockReorderAlerts.id,
      })
      .from(stockReorderRules)
      .innerJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, scope.tenantId),
          eq(catalogItems.id, stockReorderRules.itemId),
        ),
      )
      .innerJoin(
        warehouses,
        and(
          eq(warehouses.tenantId, scope.tenantId),
          eq(warehouses.organizationId, scope.organizationId),
          eq(warehouses.id, stockReorderRules.warehouseId),
        ),
      )
      .leftJoin(
        stockReorderAlerts,
        and(
          eq(stockReorderAlerts.tenantId, scope.tenantId),
          eq(stockReorderAlerts.organizationId, scope.organizationId),
          eq(stockReorderAlerts.ruleId, stockReorderRules.id),
          isNull(stockReorderAlerts.resolvedAt),
        ),
      )
      .where(and(...filters))
      .orderBy(asc(stockReorderRules.id));
    return rows;
  }

  async evaluate(
    tx: DbTransaction,
    scope: TxScope,
    states: readonly RuleState[],
  ): Promise<EvaluateResult> {
    const availability = new Map<string, string>();
    const byWarehouse = new Map<string, Set<string>>();
    for (const state of states) {
      if (!state.active) continue;
      const items = byWarehouse.get(state.warehouseId) ?? new Set<string>();
      items.add(state.itemId);
      byWarehouse.set(state.warehouseId, items);
    }
    for (const [warehouseId, itemIds] of byWarehouse) {
      const rows = await this.availability.forItems(scope, [...itemIds], warehouseId);
      for (const row of rows) availability.set(`${warehouseId}:${row.itemId}`, row.available);
    }

    const result: EvaluateResult = { opened: 0, resolved: 0 };
    for (const state of states) {
      const available = state.active
        ? (availability.get(`${state.warehouseId}:${state.itemId}`) ?? '0.0000')
        : '0.0000';
      const decision = decideAlert({
        active: state.active,
        available,
        minQuantity: state.minQuantity,
        hasOpenAlert: state.openAlertId !== null,
      });
      if (decision === 'open') {
        const inserted = await tx
          .insert(stockReorderAlerts)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            ruleId: state.ruleId,
            availableAtOpen: new Dec(available).toFixed(4),
          })
          .onConflictDoNothing()
          .returning({ id: stockReorderAlerts.id });
        const alert = inserted[0];
        if (!alert) continue;
        const dedupeKey = reorderNoticeKey(alert.id);
        for (const role of ['procurement', 'warehouse'] as const) {
          await this.notify.notifyRole(tx, role, {
            title: `${state.itemCode} is at or below its minimum`,
            body: `${state.itemName} in ${state.warehouseName}: ${quantityText(available)} available, minimum ${quantityText(state.minQuantity)}.`,
            link: REORDER_LINK,
            dedupeKey,
            email: {
              template: 'inventory.reorder',
              vars: {
                itemCode: state.itemCode,
                itemName: state.itemName,
                warehouseName: state.warehouseName,
                available: quantityText(available),
                minQuantity: quantityText(state.minQuantity),
                linkPath: REORDER_LINK,
              },
            },
          });
        }
        await this.events.publish(tx, {
          type: 'stock.reorder_alert_opened',
          entityId: alert.id,
          payload: {
            alertId: alert.id,
            itemId: state.itemId,
            warehouseId: state.warehouseId,
            available: new Dec(available).toFixed(4),
            minQuantity: state.minQuantity,
          },
        });
        await this.audit.record(tx, {
          action: 'inventory.reorder.alert_opened',
          entityType: REORDER_AUDIT_ALERTS,
          entityId: alert.id,
          after: { ruleId: state.ruleId, available, minQuantity: state.minQuantity },
        });
        result.opened += 1;
        continue;
      }
      if (decision === 'resolve_restocked' || decision === 'resolve_rule_off') {
        const reason = decision === 'resolve_restocked' ? 'restocked' : 'rule_off';
        const updated = await tx
          .update(stockReorderAlerts)
          .set({ resolvedAt: new Date(), resolvedReason: reason })
          .where(
            and(
              eq(stockReorderAlerts.tenantId, scope.tenantId),
              eq(stockReorderAlerts.organizationId, scope.organizationId),
              eq(stockReorderAlerts.id, state.openAlertId!),
              isNull(stockReorderAlerts.resolvedAt),
            ),
          )
          .returning({ id: stockReorderAlerts.id });
        if (updated.length === 0) continue;
        await this.audit.record(tx, {
          action: 'inventory.reorder.alert_resolved',
          entityType: REORDER_AUDIT_ALERTS,
          entityId: state.openAlertId!,
          after: { reason, available },
        });
        result.resolved += 1;
      }
    }
    return result;
  }
}
