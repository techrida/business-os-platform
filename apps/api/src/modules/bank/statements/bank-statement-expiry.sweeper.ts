// Bank statement preview expiry (P7 unit F18): previews older than a day become expired in every tenant and entity.
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import { BANK_STATEMENT_EXPIRE_JOB, BANK_STATEMENT_QUEUE } from './bank-statement.constants';

export interface BankStatementExpiryResult {
  expired: number;
  skipped: number;
  failedTenants: number;
}

@Injectable()
export class BankStatementExpirySweeper {
  constructor(private readonly tenants: TenantRunner) {}

  sweep(_now: Date = new Date()): Promise<BankStatementExpiryResult> {
    throw new Error('not implemented');
  }
}

@Processor(BANK_STATEMENT_QUEUE)
export class BankStatementExpiryProcessor extends WorkerHost {
  constructor(
    private readonly sweeper: BankStatementExpirySweeper,
    private readonly tenants: TenantRunner,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === BANK_STATEMENT_EXPIRE_JOB) {
      const result = await this.tenants.forEachTenant(BANK_STATEMENT_EXPIRE_JOB, async () => {
        await this.sweeper.sweep();
      });
      assertSweepSucceeded(BANK_STATEMENT_EXPIRE_JOB, result);
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown bank statement expiry job: ${job.name}`);
  }
}

@Injectable()
export class BankStatementExpiryScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(BANK_STATEMENT_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    throw new Error('not implemented');
  }
}
