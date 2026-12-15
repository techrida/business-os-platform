import type { SignedLinkDto } from '@bos/contracts';
import { deliveryOrders, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import { DB, type Db } from '../../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../../platform/db/tx';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import {
  retryGivenUpRender,
  type RenderFailureOwner,
} from '../../../invoices/render/render-failures';
import { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { DELIVERY_ORDER_AUDIT_ENTITY, notFound } from '../delivery-order.rules';
import { deliveryNotePdf, noteOwnerOf } from './delivery-note-state';
import { DELIVERY_ORDER_OWNER_TYPE } from './delivery-order-owner.policy';
import { DeliveryNoteRenderNudge } from './delivery-note-render.nudge';

const notReady = () =>
  new ConflictException({
    code: 'conflict',
    message: 'The delivery note is still being prepared.',
  });
const renderFailed = () =>
  new ConflictException({
    code: 'conflict',
    message: 'The delivery note could not be prepared. Try again.',
  });
const scanRefused = () =>
  new NotFoundException({ code: 'not_found', message: 'The delivery note is not available.' });

@Injectable()
export class DeliveryNoteDocumentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly caller: DeliveryOrdersCaller,
    private readonly audit: AuditService,
    @Optional() private readonly nudge?: DeliveryNoteRenderNudge,
  ) {}

  async link(id: string): Promise<SignedLinkDto> {
    const { scope, actor } = this.caller.current();
    const state = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [head] = await tx
          .select({ status: deliveryOrders.status })
          .from(deliveryOrders)
          .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, id)));
        if (!head || (head.status !== 'dispatched' && head.status !== 'delivered')) return null;
        return deliveryNotePdf(tx, scope, id);
      },
      READ_ONLY,
    );
    if (state === null) throw notFound('Delivery order');
    if (state.kind === 'preparing') throw notReady();
    if (state.kind === 'failed') throw renderFailed();
    if (state.kind === 'scan_refused') throw scanRefused();
    try {
      return await this.documents.issueLinkForOwner(
        scope,
        { ownerType: DELIVERY_ORDER_OWNER_TYPE, ownerId: id },
        state.documentId,
      );
    } catch (error) {
      if (error instanceof NotFoundException) throw scanRefused();
      throw error;
    }
  }

  async retry(id: string): Promise<{ state: 'queued' }> {
    const { scope, actor } = this.caller.current();
    await withTx(this.db, scope, actor, async (tx) => {
      const [head] = await tx
        .select({ id: deliveryOrders.id })
        .from(deliveryOrders)
        .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, id)));
      if (!head) throw notFound('Delivery order');
      const owner: RenderFailureOwner = noteOwnerOf(scope, id);
      const cleared = await retryGivenUpRender(tx, owner);
      if (cleared === null) {
        throw new ConflictException({
          code: 'conflict',
          message: 'The delivery note has not failed.',
        });
      }
      await this.audit.record(tx, {
        action: 'delivery_order.pdf_retry_requested',
        entityType: DELIVERY_ORDER_AUDIT_ENTITY,
        entityId: id,
        before: { attempts: cleared.attempts, failureKind: cleared.kind },
        after: { state: 'queued' },
      });
    });
    await this.nudge?.nudge(scope, id);
    return { state: 'queued' };
  }
}
