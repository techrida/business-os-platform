import type { AcknowledgeDeliveryOrderBody, DeliveryOrderView } from '@bos/contracts';
import { deliveryOrders, documents, documentVersions, scoped } from '@bos/db';
import {
  ConflictException,
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import { can } from '../../../../platform/authz/can';
import { DB, type Db } from '../../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../../platform/db/idempotency';
import { type DbTransaction, type TxScope, withTx } from '../../../../platform/db/tx';
import { EventsService } from '../../../../platform/events/events.service';
import {
  assertNotInfected,
  newestNonRejected,
} from '../../../../platform/documents/documents.service';
import { SalesOrdersService } from '../../../sales-orders/sales-orders.service';
import { DELIVERY_ORDER_AUDIT_ENTITY, invalidTransition, notFound } from '../delivery-order.rules';
import { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { loadDeliveryOrderView } from '../delivery-orders.read';
import { DELIVERY_ORDER_OWNER_TYPE } from '../render/delivery-order-owner.policy';
import { deliveryLineToBill } from './delivery-billing-line';

@Injectable()
export class DeliveryAcknowledgeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: DeliveryOrdersCaller,
    private readonly salesOrders: SalesOrdersService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  acknowledge(
    id: string,
    body: AcknowledgeDeliveryOrderBody,
    key: string,
  ): Promise<DeliveryOrderView> {
    return this.command('inventory.delivery.acknowledge', key, id, body, 200, async (tx, scope) => {
      const { actor } = this.caller.current();
      const row = await this.lockDeliveryOrder(tx, scope, id, body.expectedVersion);
      if (row.status !== 'dispatched') {
        throw invalidTransition('Only a dispatched delivery order can be recorded as delivered.');
      }
      const [document] = await tx
        .select({ id: documents.id, createdBy: documents.createdBy })
        .from(documents)
        .where(
          scoped(scope).where(
            documents,
            and(
              eq(documents.id, body.ackDocumentId),
              eq(documents.ownerType, DELIVERY_ORDER_OWNER_TYPE),
              eq(documents.ownerId, id),
              isNull(documents.removedAt),
            ),
          ),
        );
      if (!document || document.createdBy === null) {
        throw new UnprocessableEntityException({
          code: 'evidence_required',
          message: 'Upload the signed delivery note.',
        });
      }
      await assertNotInfected(tx, scope, [body.ackDocumentId]);
      const versions = await tx
        .select({ version: documentVersions.version, status: documentVersions.status })
        .from(documentVersions)
        .where(
          scoped(scope).where(
            documentVersions,
            eq(documentVersions.documentId, body.ackDocumentId),
          ),
        );
      if (newestNonRejected(versions)?.status !== 'clean') {
        throw new UnprocessableEntityException({
          code: 'evidence_required',
          message:
            'Wait until the signed delivery note has been checked, then record the delivery.',
        });
      }

      const acknowledgedAt = new Date();
      await updateVersioned(tx, deliveryOrders, id, body.expectedVersion, {
        status: 'delivered',
        acknowledgedAt,
        acknowledgedBy: actor.id,
        receivedByName: body.receivedByName,
        ackDocumentId: body.ackDocumentId,
        updatedAt: acknowledgedAt,
      });
      await this.events.publish(tx, {
        type: 'delivery_order.delivered',
        entityId: id,
        payload: {
          deliveryOrderId: id,
          number: row.number!,
          salesOrderId: row.salesOrderId,
          receivedByName: body.receivedByName,
          acknowledgedAt: acknowledgedAt.toISOString(),
        },
      });
      const seq = await deliveryLineToBill(tx, scope, row.salesOrderId);
      if (seq !== null) {
        await this.salesOrders.markBillableFromDelivery(tx, scope, actor, {
          salesOrderId: row.salesOrderId,
          scheduleLineSeq: seq,
          projectId: null,
          milestoneId: null,
          trigger: 'delivery_acknowledged',
          evidenceDocumentIds: [body.ackDocumentId],
          waiverApprovalRequestId: null,
          idempotencyKey: `delivery_order:${id}:delivered`,
        });
      }
      const after = await loadDeliveryOrderView(tx, scope, id, this.opts());
      await this.audit.record(tx, {
        action: 'inventory.delivery.acknowledged',
        entityType: DELIVERY_ORDER_AUDIT_ENTITY,
        entityId: id,
        after,
        meta: { ackDocumentId: body.ackDocumentId, billedScheduleLineSeq: seq },
      });
      return after;
    });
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
}
