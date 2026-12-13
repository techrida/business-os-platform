// The attendance import preview expiry job (P7 unit H17, section 8h; worker only). A preview nobody commits keeps the
// parsed punches, including their times and device user ids, in `attendance_import_batches.rows`, so every hour this
// job finds the previewed batches older than 7 days and moves each to `expired`, clearing its rows. Committed batches
// are the record of the import and are never touched. Safe to repeat and to run on two workers at once: every batch
// is checked and updated in its entity's own transaction, the row is locked with SKIP LOCKED and the UPDATE names the
// status again, so a batch committed meanwhile is skipped.
//
// R-80: a tenant or entity failure fails the job so the next hourly occurrence can recover (no immediate retry
// guarantee); the log and the thrown detail carry a fixed kind, never an error message, because a message can carry
// file content.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { attendanceImportBatches, organizations, scoped } from '@bos/db';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, asc, eq, lt, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { TenantRunner } from '../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../platform/db/tenant-sweep';
import { READ_ONLY, type DbTransaction, type TxScope } from '../../platform/db/tx';

export const ATTENDANCE_IMPORT_EXPIRY_QUEUE = 'people.attendance.import-expiry';
export const ATTENDANCE_IMPORT_EXPIRY_JOB = 'people.attendance.import-expiry';
/** A preview is kept this long; a seven day window leaves a weekend and a holiday for the check. */
export const ATTENDANCE_IMPORT_PREVIEW_TTL_DAYS = 7;
export const ATTENDANCE_IMPORT_EXPIRY_EVERY_MS = 60 * 60_000;
/** Batches handled per entity per run; a larger backlog drains over the following runs. */
export const ATTENDANCE_IMPORT_EXPIRY_BATCH = 200;

/** The entities of the tenant, in a stable order. */
async function readEntities(tx: DbTransaction, scope: TxScope): Promise<{ id: string }[]> {
  return await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.tenantId, scope.tenantId))
    .orderBy(asc(organizations.id));
}

@Processor(ATTENDANCE_IMPORT_EXPIRY_QUEUE)
export class AttendanceImportExpiryProcessor extends WorkerHost {
  private readonly logger = new Logger(AttendanceImportExpiryProcessor.name);

  constructor(
    private readonly runner: TenantRunner,
    private readonly audit: AuditService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== ATTENDANCE_IMPORT_EXPIRY_JOB) {
      throw new Error(`Unknown people.attendance.import-expiry job: ${job.name}`);
    }
    const result = await this.sweep();
    // An entity failure is caught per entity so the rest still run; the job still fails so the next hourly occurrence
    // can recover (R-80).
    if (result.failed > 0) {
      throw new Error('people.attendance.import-expiry: one or more entities failed');
    }
  }

  /** One run over every tenant and entity. `now` is a parameter so tests need no waiting. */
  async sweep(now: Date = new Date()): Promise<{ expired: number; failed: number }> {
    const cutoff = new Date(now.getTime() - ATTENDANCE_IMPORT_PREVIEW_TTL_DAYS * 86_400_000);
    const result = { expired: 0, failed: 0 };

    const tenants = await this.runner.forEachTenant(
      ATTENDANCE_IMPORT_EXPIRY_JOB,
      async (scope, actor) => {
        let entities: { id: string }[];
        try {
          entities = await this.runner.runInTenant(
            scope,
            actor,
            async (tx) => await readEntities(tx, scope),
            READ_ONLY,
          );
        } catch {
          // TenantRunner logs callback failures; do not let database details expose uploaded file content.
          throw new Error('attendance import expiry entity enumeration failed');
        }
        for (const entity of entities) {
          const entityScope = { tenantId: scope.tenantId, organizationId: entity.id };
          try {
            const n = await this.runner.runInTenant(
              entityScope,
              actor,
              async (tx) => await this.expireIn(tx, entityScope, cutoff),
            );
            result.expired += n;
          } catch (error) {
            result.failed += 1;
            // The entity id and the error kind only: a database or parser message can carry file content.
            this.logger.error(
              `people.attendance.import-expiry: entity ${entity.id} failed: ${
                error instanceof Error ? error.name : 'error'
              }`,
            );
          }
        }
      },
    );

    // R-80: a tenant-level failure fails the run instead of returning success. The failure entries are sanitized
    // before the assertion, because assertSweepSucceeded puts their messages into the thrown error.
    assertSweepSucceeded(ATTENDANCE_IMPORT_EXPIRY_JOB, {
      ...tenants,
      failed: tenants.failed.map((failed) => ({ tenantId: failed.tenantId, message: 'error' })),
    });

    this.logger.log(
      `people.attendance.import-expiry: ${result.expired} expired, ${result.failed} failed`,
    );
    return result;
  }

  private async expireIn(tx: DbTransaction, scope: TxScope, cutoff: Date): Promise<number> {
    const s = scoped(scope);
    const due = await tx
      .select({
        id: attendanceImportBatches.id,
        fileName: attendanceImportBatches.fileName,
        rowsTotal: attendanceImportBatches.rowsTotal,
      })
      .from(attendanceImportBatches)
      .where(
        s.where(
          attendanceImportBatches,
          and(
            eq(attendanceImportBatches.status, 'previewed'),
            lt(attendanceImportBatches.createdAt, cutoff),
          ),
        ),
      )
      .orderBy(asc(attendanceImportBatches.createdAt), asc(attendanceImportBatches.id))
      .limit(ATTENDANCE_IMPORT_EXPIRY_BATCH)
      .for('update', { skipLocked: true });

    let expired = 0;
    for (const batch of due) {
      const updated = await tx
        .update(attendanceImportBatches)
        .set({
          status: 'expired',
          rows: null,
          version: sql`${attendanceImportBatches.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          s.where(
            attendanceImportBatches,
            and(
              eq(attendanceImportBatches.id, batch.id),
              eq(attendanceImportBatches.status, 'previewed'),
            ),
          ),
        )
        .returning({ id: attendanceImportBatches.id });
      if (updated.length !== 1) continue;
      expired += 1;
      await this.audit.record(tx, {
        action: 'attendance.import.expired',
        entityType: 'attendance_import_batches',
        entityId: batch.id,
        meta: {
          fileName: batch.fileName,
          rowsTotal: batch.rowsTotal,
          ttlDays: ATTENDANCE_IMPORT_PREVIEW_TTL_DAYS,
        },
      });
    }
    return expired;
  }
}

/** Registers the hourly sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class AttendanceImportExpiryScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(ATTENDANCE_IMPORT_EXPIRY_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      ATTENDANCE_IMPORT_EXPIRY_JOB,
      { every: ATTENDANCE_IMPORT_EXPIRY_EVERY_MS },
      { name: ATTENDANCE_IMPORT_EXPIRY_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
