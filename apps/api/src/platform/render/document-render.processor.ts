// The one processor and the one one-minute schedule of the shared PDF render queue. Both live only in
// DocumentRenderModule: a copy in each worker module would start one BullMQ worker per copy on the same queue.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import {
  DOCUMENT_RENDER_JOB_CONCURRENCY,
  DOCUMENT_RENDER_ONE_JOB,
  DOCUMENT_RENDER_QUEUE,
  DOCUMENT_RENDER_SWEEP_EVERY_MS,
  DOCUMENT_RENDER_SWEEP_JOB,
  type DocumentRenderKind,
  DocumentRenderJobSchema,
  LEGACY_RENDER_SCHEDULERS,
} from './document-render.constants';
import { DocumentRenderRegistry } from './document-render.registry';

@Processor(DOCUMENT_RENDER_QUEUE, { concurrency: DOCUMENT_RENDER_JOB_CONCURRENCY })
export class DocumentRenderProcessor extends WorkerHost {
  private readonly log = new Logger(DocumentRenderProcessor.name);

  constructor(private readonly registry: DocumentRenderRegistry) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === DOCUMENT_RENDER_SWEEP_JOB) {
      // One kind failing must not starve the others; the job still fails so BullMQ keeps it visible.
      const failed: DocumentRenderKind[] = [];
      for (const handler of this.registry.registered()) {
        try {
          await handler.sweep();
        } catch (error) {
          // The kind and the error's name only: a render error message can carry customer data.
          const name = error instanceof Error ? error.name : 'error';
          this.log.error(
            `document render sweep failed: kind=${handler.kind} kind_of_error=${name}`,
          );
          failed.push(handler.kind);
        }
      }
      if (failed.length > 0) {
        throw new Error('document render sweep failed for: ' + failed.join(', '));
      }
      return;
    }
    if (job.name === DOCUMENT_RENDER_ONE_JOB) {
      const { kind, tenantId, organizationId, id } = DocumentRenderJobSchema.parse(job.data);
      await this.registry.get(kind).renderNow({ tenantId, organizationId }, id);
      return;
    }
    throw new Error('Unknown document render job: ' + job.name);
  }
}

/**
 * Registers the one-minute sweep (upsertJobScheduler is idempotent, so restarts never stack schedules) and removes the
 * schedules the three old per-type render queues left in Valkey.
 */
@Injectable()
export class DocumentRenderScheduler implements OnApplicationBootstrap {
  private readonly log = new Logger(DocumentRenderScheduler.name);

  constructor(
    @InjectQueue(DOCUMENT_RENDER_QUEUE) private readonly queue: Queue,
    @InjectQueue('quotation.render') private readonly legacyQuotation: Queue,
    @InjectQueue('invoice.render') private readonly legacyInvoice: Queue,
    @InjectQueue('purchase-order.render') private readonly legacyPurchaseOrder: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      DOCUMENT_RENDER_SWEEP_JOB,
      { every: DOCUMENT_RENDER_SWEEP_EVERY_MS },
      { name: DOCUMENT_RENDER_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
    const legacy: [Queue, string][] = [
      [this.legacyQuotation, LEGACY_RENDER_SCHEDULERS[0].scheduler],
      [this.legacyInvoice, LEGACY_RENDER_SCHEDULERS[1].scheduler],
      [this.legacyPurchaseOrder, LEGACY_RENDER_SCHEDULERS[2].scheduler],
    ];
    for (const [queue, scheduler] of legacy) {
      try {
        await queue.removeJobScheduler(scheduler);
      } catch {
        this.log.warn(`could not remove the old render schedule: ${scheduler}`);
      }
    }
  }
}
