// The shared PDF render pipeline. Each document kind, including delivery orders, registers a handler from its worker
// module; all kinds use this queue, registry, gate, processor and scheduler.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { CoreConfig } from '../config/config';
import { DOCUMENT_RENDER_QUEUE } from './document-render.constants';
import { DocumentRenderProcessor, DocumentRenderScheduler } from './document-render.processor';
import { DocumentRenderRegistry } from './document-render.registry';
import { RENDER_GATE, RenderGate } from './render-gate';

@Module({
  imports: [
    BullModule.registerQueue(
      { name: DOCUMENT_RENDER_QUEUE },
      { name: 'quotation.render' },
      { name: 'invoice.render' },
      { name: 'purchase-order.render' },
      { name: 'delivery-order.render' },
    ),
  ],
  providers: [
    DocumentRenderRegistry,
    {
      provide: RENDER_GATE,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => new RenderGate(config.RENDER_CONCURRENCY),
    },
    DocumentRenderProcessor,
    DocumentRenderScheduler,
  ],
  exports: [DocumentRenderRegistry, RENDER_GATE],
})
export class DocumentRenderModule {}
