// Bank statement preview expiry (P7 unit F18): previews older than a day become expired in every tenant and entity.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { bankStatements, scoped } from '@bos/db';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { and, asc, eq, lt, sql } from 'drizzle-orm';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { READ_ONLY, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import {
  BANK_STATEMENT_EXPIRE_EVERY_MS,
  BANK_STATEMENT_EXPIRE_JOB,
  BANK_STATEMENT_EXPIRY_ACTOR,
  BANK_STATEMENT_PREVIEW_TTL_HOURS,
  BANK_STATEMENT_QUEUE,
} from './bank-statement.constants';

export interface BankStatementExpiryResult {
  expired: number;
  skipped: number;
  failedTenants: number;
}

@Injectable()
export class BankStatementExpirySweeper {
  private readonly logger = new Logger(BankStatementExpirySweeper.name);

  constructor(private readonly tenants: TenantRunner) {}

  async sweep(now: Date = new Date()): Promise<BankStatementExpiryResult> {
    const cutoff = new Date(now.getTime() - BANK_STATEMENT_PREVIEW_TTL_HOURS * 60 * 60_000);
    const result: BankStatementExpiryResult = { expired: 0, skipped: 0, failedTenants: 0 };
    const run = await this.tenants.forEachTenant(
      BANK_STATEMENT_EXPIRY_ACTOR,
      async (scope, actor) => {
        const due = await this.tenants.runInTenant(
          scope,
          actor,
          async (tx) =>
            await tx
              .select({ id: bankStatements.id, organizationId: bankStatements.organizationId })
              .from(bankStatements)
              .where(
                and(
                  eq(bankStatements.tenantId, scope.tenantId),
                  eq(bankStatements.status, 'previewed'),
                  lt(bankStatements.createdAt, cutoff),
                ),
              )
              .orderBy(asc(bankStatements.createdAt))
              .limit(500),
          READ_ONLY,
        );
        for (const statement of due) {
          const entityScope = {
            tenantId: scope.tenantId,
            organizationId: statement.organizationId,
          };
          const outcome = await this.tenants.runInTenant(
            entityScope,
            actor,
            async (tx) => await this.expireOne(tx, entityScope, statement.id, cutoff),
          );
          result[outcome] += 1;
        }
      },
    );
    result.failedTenants = run.failed.length;
    this.logger.log(
      `bank statement expiry: ${result.expired} expired, ${result.skipped} skipped, ${result.failedTenants} tenants failed`,
    );
    return result;
  }

  private async expireOne(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    cutoff: Date,
  ): Promise<'expired' | 'skipped'> {
    const [updated] = await tx
      .update(bankStatements)
      .set({
        status: 'expired',
        rows: [],
        version: sql`${bankStatements.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        scoped(scope).where(
          bankStatements,
          and(
            eq(bankStatements.id, id),
            eq(bankStatements.status, 'previewed'),
            lt(bankStatements.createdAt, cutoff),
          ),
        ),
      )
      .returning({ id: bankStatements.id });
    return updated !== undefined ? 'expired' : 'skipped';
  }
}

@Processor(BANK_STATEMENT_QUEUE)
export class BankStatementExpiryProcessor extends WorkerHost {
  constructor(private readonly sweeper: BankStatementExpirySweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === BANK_STATEMENT_EXPIRE_JOB) {
      const result = await this.sweeper.sweep();
      if (result.failedTenants > 0) {
        throw new Error(`bank statement expiry: ${result.failedTenants} tenant(s) failed`);
      }
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown bank statement expiry job: ${job.name}`);
  }
}

/** Registers the sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class BankStatementExpiryScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(BANK_STATEMENT_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      BANK_STATEMENT_EXPIRE_JOB,
      { every: BANK_STATEMENT_EXPIRE_EVERY_MS },
      { name: BANK_STATEMENT_EXPIRE_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
