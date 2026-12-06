import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { DOCUMENT_RENDER_JOB_CONCURRENCY, DOCUMENT_RENDER_QUEUE } from './document-render.constants';
import { DocumentRenderRegistry } from './document-render.registry';

@Processor(DOCUMENT_RENDER_QUEUE, { concurrency: DOCUMENT_RENDER_JOB_CONCURRENCY })
export class DocumentRenderProcessor extends WorkerHost {
  constructor(private readonly registry: DocumentRenderRegistry) {
    super();
  }

  async process(_job: Job): Promise<void> {
    throw new Error('not implemented');
  }
}

@Injectable()
export class DocumentRenderScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectQueue(DOCUMENT_RENDER_QUEUE) private readonly queue: Queue,
    @InjectQueue('quotation.render') private readonly legacyQuotation: Queue,
    @InjectQueue('invoice.render') private readonly legacyInvoice: Queue,
    @InjectQueue('purchase-order.render') private readonly legacyPurchaseOrder: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    throw new Error('not implemented');
  }
}
