import type {
  DeliveryGateStatus,
  DeliveryOrderView,
  DispatchDeliveryOrderBody,
} from '@bos/contracts';
import { deliveryOrderLines, deliveryOrderSerials, deliveryOrders, scoped } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { ConflictException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import { can } from '../../../../platform/authz/can';
import { DB, type Db } from '../../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../../platform/db/tx';
import { EventsService } from '../../../../platform/events/events.service';
import { DeliveryGate } from '../../../sales-orders/delivery-gate';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../../ports/stock-posting.port';
import { DELIVERY_ORDER_AUDIT_ENTITY, invalidTransition, notFound } from '../delivery-order.rules';
import { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { loadDeliveryOrderView } from '../delivery-orders.read';
import { DeliveryNoteRenderNudge } from '../render/delivery-note-render.nudge';
import { dispatchComponents, dispatchPostingEvent } from './dispatch-posting';
import { holdStateFromGate, warrantyEnd } from './hold-state';

@Injectable()
export class DeliveryDispatchService {
  private readonly logger = new Logger(DeliveryDispatchService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: DeliveryOrdersCaller,
    private readonly stock: StockLedgerService,
    private readonly gate: DeliveryGate,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
    @Optional() private readonly nudge?: DeliveryNoteRenderNudge,
  ) {}

  async dispatch(
    id: string,
    body: DispatchDeliveryOrderBody,
    key: string,
  ): Promise<DeliveryOrderView> {
    const { scope, actor } = this.caller.current();
    let view: DeliveryOrderView;
    try {
      view = await this.command(
        'inventory.delivery.dispatch',
        key,
        id,
        body,
        200,
        async (tx, txScope) => {
          const [head] = await tx
            .select({ salesOrderId: deliveryOrders.salesOrderId })
            .from(deliveryOrders)
            .where(scoped(txScope).where(deliveryOrders, eq(deliveryOrders.id, id)));
          if (!head) throw notFound('Delivery order');

          // Lock the sales order before the delivery order. Sales order release takes the same first lock.
          await this.gate.assertReleasable(tx, txScope, head.salesOrderId);
          const row = await this.lockDeliveryOrder(tx, txScope, id, body.expectedVersion);
          if (row.status !== 'reserved') {
            throw invalidTransition('Only a reserved delivery order can be dispatched.');
          }

          const lines = await tx
            .select({
              id: deliveryOrderLines.id,
              itemId: deliveryOrderLines.itemId,
              quantity: deliveryOrderLines.quantity,
              locationId: deliveryOrderLines.locationId,
              batchId: deliveryOrderLines.batchId,
              warrantyMonths: deliveryOrderLines.warrantyMonths,
              lineNo: deliveryOrderLines.lineNo,
            })
            .from(deliveryOrderLines)
            .where(
              and(
                eq(deliveryOrderLines.tenantId, txScope.tenantId),
                eq(deliveryOrderLines.organizationId, txScope.organizationId),
                eq(deliveryOrderLines.deliveryOrderId, id),
              ),
            )
            .orderBy(asc(deliveryOrderLines.lineNo));
          const lineIds = lines.map((line) => line.id);
          const serialRows =
            lineIds.length === 0
              ? []
              : await tx
                  .select({
                    lineId: deliveryOrderSerials.deliveryOrderLineId,
                    serialId: deliveryOrderSerials.serialId,
                  })
                  .from(deliveryOrderSerials)
                  .where(
                    and(
                      eq(deliveryOrderSerials.tenantId, txScope.tenantId),
                      eq(deliveryOrderSerials.organizationId, txScope.organizationId),
                      inArray(deliveryOrderSerials.deliveryOrderLineId, lineIds),
                    ),
                  );
          const serialsByLine = new Map<string, string[]>();
          for (const serial of serialRows) {
            const values = serialsByLine.get(serial.lineId) ?? [];
            values.push(serial.serialId);
            serialsByLine.set(serial.lineId, values);
          }

          const movements = await this.stock.postOut(
            tx,
            txScope,
            actor,
            { sourceType: 'delivery_order', sourceId: id, occurredOn: body.dispatchedOn },
            lines.map((line) => ({
              sourceLineId: line.id,
              movementType: 'delivery' as const,
              itemId: line.itemId,
              place: {
                warehouseId: row.warehouseId,
                locationId: line.locationId!,
                batchId: line.batchId,
              },
              quantity: line.quantity,
              ...(serialsByLine.get(line.id)?.length
                ? { serialIds: serialsByLine.get(line.id)! }
                : {}),
              fromReservation: true,
              delivery: {
                customerPartyId: row.customerPartyId!,
                salesOrderId: row.salesOrderId,
                projectId: row.projectId,
                deliveryOrderLineId: line.id,
                customerWarrantyUntil: warrantyEnd(body.dispatchedOn, line.warrantyMonths),
              },
            })),
          );
          for (const movement of movements) {
            await tx
              .update(deliveryOrderLines)
              .set({ costNpr: new Dec(movement.valueNpr).abs().toFixed(2), updatedAt: new Date() })
              .where(
                and(
                  eq(deliveryOrderLines.tenantId, txScope.tenantId),
                  eq(deliveryOrderLines.organizationId, txScope.organizationId),
                  eq(deliveryOrderLines.id, movement.sourceLineId),
                ),
              );
          }

          const postingInput = {
            deliveryOrderId: id,
            number: row.number!,
            dispatchedOn: body.dispatchedOn,
            customerPartyId: row.customerPartyId!,
            projectId: row.projectId,
            movements,
          };
          if (dispatchComponents(postingInput).length > 0) {
            await this.posting.post(tx, txScope, actor, dispatchPostingEvent(postingInput));
          }

          const holdState = holdStateFromGate(await this.gate.status(txScope, row.salesOrderId));
          await updateVersioned(tx, deliveryOrders, id, body.expectedVersion, {
            status: 'dispatched',
            holdState,
            dispatchedOn: body.dispatchedOn,
            dispatchedAt: new Date(),
            dispatchedBy: actor.id,
            carrierNote: body.carrierNote ?? null,
            updatedAt: new Date(),
          });
          const serialNoByLine = new Map(
            movements.map((movement) => [
              movement.sourceLineId,
              movement.serials.map((serial) => serial.serialNo),
            ]),
          );
          await this.events.publish(tx, {
            type: 'delivery_order.dispatched',
            entityId: id,
            payload: {
              deliveryOrderId: id,
              number: row.number!,
              salesOrderId: row.salesOrderId,
              customerPartyId: row.customerPartyId!,
              dispatchedOn: body.dispatchedOn,
              lines: lines.map((line) => ({
                itemId: line.itemId,
                quantity: line.quantity,
                serialNos: serialNoByLine.get(line.id) ?? [],
              })),
            },
          });
          const after = await loadDeliveryOrderView(tx, txScope, id, this.opts());
          await this.audit.record(tx, {
            action: 'inventory.delivery.dispatched',
            entityType: DELIVERY_ORDER_AUDIT_ENTITY,
            entityId: id,
            after,
            meta: { holdState, dispatchedOn: body.dispatchedOn },
          });
          return after;
        },
      );
    } catch (error) {
      if (this.codeOf(error) === 'delivery_hold') await this.recordBlocked(scope, actor, id);
      throw error;
    }
    await this.nudge?.nudge(scope, id);
    return view;
  }

  async hold(id: string): Promise<DeliveryGateStatus> {
    const { scope, actor } = this.caller.current();
    const salesOrderId = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [head] = await tx
          .select({ salesOrderId: deliveryOrders.salesOrderId })
          .from(deliveryOrders)
          .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, id)));
        if (!head) throw notFound('Delivery order');
        return head.salesOrderId;
      },
      READ_ONLY,
    );
    return this.gate.status(scope, salesOrderId);
  }

  private opts() {
    const { principal } = this.caller.current();
    return {
      showCost: can(principal, 'inventory.cost.read').allowed,
      mayPrepare: can(principal, 'inventory.delivery.prepare').allowed,
      mayDispatch: can(principal, 'inventory.delivery.dispatch').allowed,
      mayAcknowledge: can(principal, 'inventory.delivery.acknowledge').allowed,
    };
  }

  private command<T>(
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

  private async lockDeliveryOrder(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    expectedVersion: number,
  ) {
    const [row] = await tx
      .select()
      .from(deliveryOrders)
      .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, id)))
      .for('update');
    if (!row) throw notFound('Delivery order');
    if (row.version !== expectedVersion) {
      throw new ConflictException({
        code: 'conflict',
        message: 'This record was changed by someone else; reload it and try again',
      });
    }
    return row;
  }

  private codeOf(error: unknown): string | undefined {
    const response = (error as { getResponse?: () => unknown } | null)?.getResponse?.();
    return typeof response === 'object' &&
      response !== null &&
      'code' in response &&
      typeof response.code === 'string'
      ? response.code
      : undefined;
  }

  private async recordBlocked(scope: TxScope, actor: Actor, id: string) {
    try {
      await withTx(this.db, scope, actor, (tx) =>
        this.audit.record(tx, {
          action: 'inventory.delivery.dispatch_blocked',
          entityType: DELIVERY_ORDER_AUDIT_ENTITY,
          entityId: id,
          meta: { reason: 'delivery_hold' },
        }),
      );
    } catch {
      this.logger.warn(`dispatch_blocked audit failed: delivery_order=${id}`);
    }
  }
}
