// The contract render sweeper (worker only, C14): every minute it finds contract versions that left draft and have
// no PDF yet, renders each (frozen clauses -> HTML -> Gotenberg -> PDF), stores the PDF as a generated document of the
// version and records its SHA-256 on the version. Each version is claimed with one conditional UPDATE first, so two
// workers never render the same version; failures are retried after the shared pauses (render-retry.ts) and the last
// one is audited. Shaped like a document render handler (sweep, renderOne) so the one render pipeline can take it.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type TenantSweepResult } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import { DocumentsService } from '../../../platform/documents/documents.service';

export { CONTRACT_RENDER_JOB_PREFIX } from '../contract-document.policy';
export const CONTRACT_RENDER_QUEUE = 'contract-render';
export const CONTRACT_RENDER_SWEEP_JOB = 'contract-render.sweep';
export const CONTRACT_RENDER_EVERY_MS = 60000;
export const CONTRACT_RENDER_BATCH = 20;
export const CONTRACT_RENDER_STALE_MS = 10 * 60000;
export const CONTRACT_RENDER_PDF = Symbol('CONTRACT_RENDER_PDF');
export const CONTRACT_RENDER_CLOCK = Symbol('CONTRACT_RENDER_CLOCK');

export interface ContractRenderSweepResult {
  rendered: number;
  failed: number;
  skipped: number;
  /** The tenant pass: failed tenants fail the job (assertSweepSucceeded); `missing` is ignored (R-80). */
  tenants: TenantSweepResult;
}

@Injectable()
export class ContractRenderSweeper {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    @Inject(CONTRACT_RENDER_PDF) private readonly pdf: { htmlToPdf(html: string): Promise<Buffer> },
    @Optional()
    @Inject(CONTRACT_RENDER_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  sweep(): Promise<ContractRenderSweepResult> {
    throw new Error('not implemented');
  }
}

@Processor(CONTRACT_RENDER_QUEUE)
export class ContractRenderProcessor extends WorkerHost {
  constructor(private readonly sweeper: ContractRenderSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === CONTRACT_RENDER_SWEEP_JOB) {
      const result = await this.sweeper.sweep();
      assertSweepSucceeded(CONTRACT_RENDER_SWEEP_JOB, result.tenants);
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown contract render job: ${job.name}`);
  }
}

/** Registers the one-minute sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class ContractRenderScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(CONTRACT_RENDER_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      CONTRACT_RENDER_SWEEP_JOB,
      { every: CONTRACT_RENDER_EVERY_MS },
      { name: CONTRACT_RENDER_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
