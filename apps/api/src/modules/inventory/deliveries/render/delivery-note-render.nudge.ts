// Called after dispatch commits, so the shared document render worker prepares the note without waiting for its sweep.
import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, Module } from '@nestjs/common';
import type { Queue } from 'bullmq';

import type { TxScope } from '../../../../platform/db/tx';
import {
  DOCUMENT_RENDER_ONE_JOB,
  DOCUMENT_RENDER_QUEUE,
} from '../../../../platform/render/document-render.constants';
import { enqueueRenderOne } from '../../../quotations/render/render-nudge';

export const DELIVERY_NOTE_RENDER_QUEUE = DOCUMENT_RENDER_QUEUE;
export const DELIVERY_NOTE_RENDER_ONE_JOB = DOCUMENT_RENDER_ONE_JOB;

@Injectable()
export class DeliveryNoteRenderNudge {
  private readonly log = new Logger(DeliveryNoteRenderNudge.name);

  constructor(@InjectQueue(DELIVERY_NOTE_RENDER_QUEUE) private readonly queue: Queue) {}

  async nudge(scope: TxScope, deliveryOrderId: string): Promise<void> {
    await enqueueRenderOne(
      this.queue,
      this.log,
      DELIVERY_NOTE_RENDER_ONE_JOB,
      {
        kind: 'delivery_order',
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        id: deliveryOrderId,
      },
      deliveryOrderId,
    );
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: DELIVERY_NOTE_RENDER_QUEUE })],
  providers: [DeliveryNoteRenderNudge],
  exports: [DeliveryNoteRenderNudge],
})
export class DeliveryNoteRenderNudgeModule {}
