// Payslip render sweeper, processor and scheduler (P7 unit F31): turns each published payslip of a locked run into
// a PDF document owned by the payslip. Every minute the sweep finds due payslips across tenants; a publish nudges
// the one job. The slow Chromium call runs outside any transaction; the row is locked and rechecked before storing.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { and, asc, eq, exists, lt, notExists, sql } from 'drizzle-orm';
import type { Job, Queue } from 'bullmq';

import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { TenantRunner, type TenantSweepResult } from '../../../platform/db/tenant-run';
import { READ_ONLY, systemActor, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import {
  PAYSLIP_OWNER_TYPE,
  PAYSLIP_RENDER_JOB_PREFIX,
} from './payslips.constants';
import {
  PayslipRenderOneJobSchema,
  PAYSLIP_RENDER_ONE_JOB,
  PAYSLIP_RENDER_QUEUE,
  PAYSLIP_RENDER_STUCK_AFTER_MS,
  PAYSLIP_RENDER_SWEEP_EVERY_MS,
  PAYSLIP_RENDER_SWEEP_JOB,
} from './payslip-render.constants';

export const PAYSLIP_RENDER_PDF = Symbol('PAYSLIP_RENDER_PDF');
export interface PayslipPdfRenderer {
  htmlToPdf(html: string): Promise<Buffer>;
}
export type PayslipRenderOutcome = 'rendered' | 'skipped' | 'failed';

@Injectable()
export class PayslipRenderSweeper {
  private readonly logger = new Logger(PayslipRenderSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly documents: DocumentsService,
    @Inject(PAYSLIP_RENDER_PDF) private readonly pdf: PayslipPdfRenderer,
  ) {}

  sweep(): Promise<TenantSweepResult> {
    throw new Error('not implemented');
  }

  renderOne(scope: TxScope, payslipId: string): Promise<PayslipRenderOutcome> {
    void scope;
    void payslipId;
    throw new Error('not implemented');
  }
}

@Processor(PAYSLIP_RENDER_QUEUE)
export class PayslipRenderProcessor extends WorkerHost {
  constructor(private readonly sweeper: PayslipRenderSweeper) {
    super();
  }

  process(job: Job): Promise<void> {
    void job;
    throw new Error('not implemented');
  }
}

@Injectable()
export class PayslipRenderScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PAYSLIP_RENDER_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    return this.queue.upsertJobScheduler(
      PAYSLIP_RENDER_SWEEP_JOB,
      { every: PAYSLIP_RENDER_SWEEP_EVERY_MS },
      { name: PAYSLIP_RENDER_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    ) as unknown as Promise<void>;
  }
}

export { and, asc, eq, exists, lt, notExists, sql, PAYSLIP_OWNER_TYPE, PAYSLIP_RENDER_JOB_PREFIX };
export type { Db, DbTransaction };
