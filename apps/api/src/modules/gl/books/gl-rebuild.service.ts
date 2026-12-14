import type { PostingRunRow } from './gl-books.rules';
import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { and, asc, eq, notExists, sql, type SQL } from 'drizzle-orm';
import { glBooks, journals, postingEvents, postingExceptions, postingRuns, scoped } from '@bos/db';

import { AuditService } from '../../../platform/audit/audit.service';
import { TenantRunner } from '../../../platform/db/db.module';
import { nudgeWithin } from '../../../platform/queue/nudge-timeout';
import type { DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import type { PostingEventRow } from '../../ledger/ledger.service';
import { GlPosterService } from '../engine/gl-poster.service';
import { lockBooks } from '../engine/books-lock';
import { readBooks } from '../engine/journal-builder';
import { kathmanduDay } from '../../invoices/invoice-support';
import {
  GL_REBUILD_JOB_OPTIONS,
  GL_REBUILD_QUEUE,
  GL_REBUILD_RUN_JOB,
} from './gl-rebuild.constants';
import { GlTieOutService } from './gl-tie-out.service';
import { GlBooksError } from './gl-books.errors';
import { GL_REBUILD_ACTOR_JOB, GL_REBUILD_CHUNK } from './gl-rebuild.constants';
import { runStatusOf } from './gl-books.rules';
import { openRefusal } from './open-refusal';

@Injectable()
export class GlRebuildService {
  private readonly log = new Logger(GlRebuildService.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly poster: GlPosterService,
    private readonly tieOuts: GlTieOutService,
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
    @InjectQueue(GL_REBUILD_QUEUE) private readonly queue: Queue,
  ) {}

  startRun(
    tx: DbTransaction,
    scope: TxScope,
    kind: 'rebuild' | 'go_live',
    generation: number,
    startedBy: string,
  ): Promise<PostingRunRow> {
    return tx
      .insert(postingRuns)
      .values({ ...scope, kind, generation, startedBy })
      .returning()
      .then(([run]) => {
        if (!run) throw new Error('posting run insert returned no row');
        return run;
      })
      .catch((error: unknown) => {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '23505' &&
          'constraint' in error &&
          error.constraint === 'posting_runs_tenant_org_running_unique'
        ) {
          throw new GlBooksError('rebuild_running', 'A rebuild of the books is already running');
        }
        throw error;
      });
  }

  async enqueue(scope: TxScope, postingRunId: string): Promise<void> {
    await nudgeWithin(
      this.log,
      `gl rebuild enqueue: ${postingRunId}`,
      () =>
        this.queue.add(
          GL_REBUILD_RUN_JOB,
          { ...scope, postingRunId },
          {
            jobId: `${GL_REBUILD_RUN_JOB}-${postingRunId}`,
            ...GL_REBUILD_JOB_OPTIONS,
          },
        ),
      (error) =>
        this.log.warn(
          `gl rebuild enqueue failed, the resume job will recover it: ${postingRunId} ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }

  async run(scope: TxScope, postingRunId: string): Promise<void> {
    const run = await this.tenants.runInTenant(
      scope,
      systemActor(GL_REBUILD_ACTOR_JOB),
      async (tx) => {
        const [run] = await tx
          .select()
          .from(postingRuns)
          .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)));
        return run?.status === 'running' ? run : undefined;
      },
      READ_ONLY,
    );
    if (!run) return;
    if (run.kind === 'go_live') return this.goLive(scope, postingRunId);
    await this.catchUp(scope, postingRunId);
    await this.switchOver(scope, postingRunId);
  }

  async catchUp(scope: TxScope, postingRunId: string): Promise<void> {
    let complete = false;
    while (!complete) {
      complete = await this.tenants.runInTenant(
        scope,
        systemActor(GL_REBUILD_ACTOR_JOB),
        async (tx) => {
          await lockBooks(tx, scope, 'share');
          const books = await readBooks(tx, scope);
          const [run] = await tx
            .select()
            .from(postingRuns)
            .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)))
            .for('update');
          if (!run || run.status !== 'running') return true;
          if (books.state !== 'trial') throw new Error('books are not in trial');

          await this.carryIgnored(tx, scope, books.generation, run.generation);
          const cursor = run.lastEventId
            ? (
                await tx
                  .select({
                    id: postingEvents.id,
                    accountingDate: postingEvents.accountingDate,
                    createdAt: postingEvents.createdAt,
                  })
                  .from(postingEvents)
                  .where(scoped(scope).where(postingEvents, eq(postingEvents.id, run.lastEventId)))
                  .limit(1)
              )[0]
            : undefined;
          const orderDate = sql`coalesce(${postingEvents.accountingDate}, (${postingEvents.createdAt} AT TIME ZONE 'Asia/Kathmandu')::date)`;
          const cursorAfter = cursor
            ? sql`(${orderDate}, ${postingEvents.createdAt}, ${postingEvents.id}) > (${cursor.accountingDate ?? sql`(${cursor.createdAt} AT TIME ZONE 'Asia/Kathmandu')::date`}, ${cursor.createdAt}, ${cursor.id})`
            : undefined;
          const rows = await this.unbuiltEvents(
            tx,
            scope,
            run.generation,
            cursorAfter,
            GL_REBUILD_CHUNK,
          );
          let posted = 0;
          let exceptions = 0;
          for (const row of rows) {
            const result = await this.poster.postIntoGeneration(
              tx,
              scope,
              { ...books, generation: run.generation },
              row,
              { numbered: false, notify: false },
            );
            if (result === 'posted') posted += 1;
            if (result === 'exception') exceptions += 1;
          }
          await tx
            .update(postingRuns)
            .set({
              ...(rows.length > 0 ? { lastEventId: rows[rows.length - 1]!.id } : {}),
              eventCount: run.eventCount + rows.length,
              journalCount: run.journalCount + posted,
              exceptionCount: run.exceptionCount + exceptions,
              updatedAt: new Date(),
            })
            .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)));
          return rows.length < GL_REBUILD_CHUNK;
        },
      );
    }
  }

  switchOver(scope: TxScope, postingRunId: string): Promise<void> {
    return this.tenants.runInTenant(scope, systemActor(GL_REBUILD_ACTOR_JOB), async (tx) => {
      await lockBooks(tx, scope, 'exclusive');
      const books = await readBooks(tx, scope);
      const [run] = await tx
        .select()
        .from(postingRuns)
        .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)))
        .for('update');
      if (!run || run.status !== 'running') return;
      if (books.state !== 'trial') throw new Error('books are not in trial');

      await this.carryIgnored(tx, scope, books.generation, run.generation);
      const [cutoffRow] = (
        await tx.execute<{ now: string }>(sql`SELECT clock_timestamp()::text AS now`)
      ).rows;
      if (!cutoffRow) throw new Error('rebuild cutoff was not recorded');
      const rows = await this.unbuiltEvents(tx, scope, run.generation);
      let posted = 0;
      let exceptions = 0;
      for (const row of rows) {
        const result = await this.poster.postIntoGeneration(
          tx,
          scope,
          { ...books, generation: run.generation },
          row,
          { numbered: false, notify: false },
        );
        if (result === 'posted') posted += 1;
        if (result === 'exception') exceptions += 1;
      }
      if (run.generation > books.generation) {
        await tx
          .update(glBooks)
          .set({
            currentGeneration: run.generation,
            version: sql`${glBooks.version} + 1`,
            updatedAt: new Date(),
          })
          .where(scoped(scope).where(glBooks));
      }
      const tieOuts = await this.tieOuts.runAll(tx, scope, kathmanduDay(new Date()));
      const status = runStatusOf(tieOuts);
      await tx
        .update(postingRuns)
        .set({
          status,
          finishedAt: new Date(),
          cutoffCreatedAt: new Date(cutoffRow.now),
          report: { tieOuts },
          eventCount: run.eventCount + rows.length,
          journalCount: run.journalCount + posted,
          exceptionCount: run.exceptionCount + exceptions,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)));
      await this.notify.notifyUser(tx, {
        userId: run.startedBy,
        title: 'Books rebuild finished',
        body: `Generation ${run.generation}: ${status === 'clean' ? 'Clean' : 'Not clean'}`,
        link: '/accounting/books',
        dedupeKey: `gl.run:${postingRunId}:finished`,
      });
    });
  }

  goLive(scope: TxScope, postingRunId: string): Promise<void> {
    return this.tenants
      .runInTenant(scope, systemActor(GL_REBUILD_ACTOR_JOB), async (tx) => {
        await lockBooks(tx, scope, 'exclusive');
        const books = await readBooks(tx, scope);
        const [run] = await tx
          .select()
          .from(postingRuns)
          .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)))
          .for('update');
        if (!run || run.status !== 'running') return;
        const refusal = await openRefusal(tx, scope, books, postingRunId);
        if (refusal) throw new GoLiveRefused(refusal.message);

        const generation = run.generation;
        await this.carryIgnored(tx, scope, books.generation, generation);
        const view = { ...books, state: 'live' as const, generation };
        const rows = await this.unbuiltEvents(tx, scope, generation);
        let posted = 0;
        let exceptions = 0;
        for (const row of rows) {
          const result = await this.poster.postIntoGeneration(tx, scope, view, row, {
            numbered: true,
            notify: false,
          });
          if (result === 'posted') posted += 1;
          if (result === 'exception') exceptions += 1;
        }
        await tx
          .update(glBooks)
          .set({
            currentGeneration: generation,
            version: sql`${glBooks.version} + 1`,
            updatedAt: new Date(),
          })
          .where(scoped(scope).where(glBooks));
        const tieOuts = await this.tieOuts.runAll(tx, scope, kathmanduDay(new Date()));
        const status = exceptions > 0 ? 'not_clean' : runStatusOf(tieOuts);
        if (status === 'not_clean') {
          throw new GoLiveNotClean(generation, tieOuts, rows.length, posted, exceptions);
        }
        const now = new Date();
        await tx
          .update(glBooks)
          .set({
            state: 'live',
            openedAt: now,
            openedBy: run.startedBy,
            version: sql`${glBooks.version} + 1`,
            updatedAt: now,
          })
          .where(scoped(scope).where(glBooks));
        const [cutoff] = (
          await tx.execute<{ now: string }>(sql`SELECT clock_timestamp()::text AS now`)
        ).rows;
        await tx
          .update(postingRuns)
          .set({
            status: 'clean',
            finishedAt: now,
            cutoffCreatedAt: cutoff ? new Date(cutoff.now) : now,
            report: { tieOuts },
            eventCount: run.eventCount + rows.length,
            journalCount: run.journalCount + posted,
            exceptionCount: run.exceptionCount + exceptions,
            updatedAt: now,
          })
          .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)));
        await this.audit.record(tx, {
          action: 'gl.books.opened',
          entityType: 'gl_books',
          entityId: scope.organizationId,
          after: { state: 'live', currentGeneration: generation },
          meta: { postingRunId, openedBy: run.startedBy },
        });
        await this.notify.notifyUser(tx, {
          userId: run.startedBy,
          title: 'Books rebuild finished',
          body: `Generation ${generation}: Clean`,
          link: '/accounting/books',
          dedupeKey: `gl.run:${postingRunId}:finished`,
        });
      })
      .catch(async (error: unknown) => {
        if (error instanceof GoLiveRefused) {
          await this.markFailed(scope, postingRunId, error.message);
          return;
        }
        if (error instanceof GoLiveNotClean) {
          await this.tenants.runInTenant(scope, systemActor(GL_REBUILD_ACTOR_JOB), async (tx) => {
            const [run] = await tx
              .select()
              .from(postingRuns)
              .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)))
              .for('update');
            if (!run || run.status !== 'running') return;
            const now = new Date();
            await tx
              .update(postingRuns)
              .set({
                status: 'not_clean',
                finishedAt: now,
                report: { tieOuts: error.tieOuts },
                eventCount: run.eventCount + error.eventCount,
                journalCount: run.journalCount + error.journalCount,
                exceptionCount: run.exceptionCount + error.exceptionCount,
                updatedAt: now,
              })
              .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)));
            await this.notify.notifyUser(tx, {
              userId: run.startedBy,
              title: 'Books rebuild finished',
              body: `Generation ${run.generation}: Not clean`,
              link: '/accounting/books',
              dedupeKey: `gl.run:${postingRunId}:finished`,
            });
          });
          return;
        }
        throw error;
      });
  }

  markFailed(scope: TxScope, postingRunId: string, error: string): Promise<void> {
    return this.tenants.runInTenant(scope, systemActor(GL_REBUILD_ACTOR_JOB), async (tx) => {
      const [run] = await tx
        .select()
        .from(postingRuns)
        .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)))
        .for('update');
      if (!run || run.status !== 'running') return;
      await tx
        .update(postingRuns)
        .set({
          status: 'failed',
          finishedAt: new Date(),
          error: error.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(postingRuns, eq(postingRuns.id, postingRunId)));
      await this.notify.notifyUser(tx, {
        userId: run.startedBy,
        title: 'Books rebuild failed',
        body: `Generation ${run.generation}: ${error.slice(0, 500)}`,
        link: '/accounting/books',
        dedupeKey: `gl.run:${postingRunId}:failed`,
      });
    });
  }

  private carryIgnored(
    tx: DbTransaction,
    scope: TxScope,
    from: number,
    to: number,
  ): Promise<number> {
    if (from === 0 || from === to) return Promise.resolve(0);
    return tx
      .execute(
        sql`
      INSERT INTO app.posting_exceptions
        (tenant_id, organization_id, posting_event_id, generation, code, detail, status, attempts, reason, resolved_by, resolved_at)
      SELECT x.tenant_id, x.organization_id, x.posting_event_id, ${to}, x.code, x.detail,
        'ignored_with_reason', x.attempts, x.reason, x.resolved_by, x.resolved_at
      FROM app.posting_exceptions x
      WHERE x.tenant_id = ${scope.tenantId} AND x.organization_id = ${scope.organizationId}
        AND x.generation = ${from} AND x.status = 'ignored_with_reason' AND x.resolved_by IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM app.posting_exceptions y
          WHERE y.tenant_id = x.tenant_id AND y.organization_id = x.organization_id
            AND y.posting_event_id = x.posting_event_id AND y.generation = ${to}
        )`,
      )
      .then((result) => result.rowCount ?? 0);
  }

  private unbuiltEvents(
    tx: DbTransaction,
    scope: TxScope,
    generation: number,
    after?: SQL,
    limit?: number,
  ): Promise<PostingEventRow[]> {
    const orderDate = sql`coalesce(${postingEvents.accountingDate}, (${postingEvents.createdAt} AT TIME ZONE 'Asia/Kathmandu')::date)`;
    return tx
      .select()
      .from(postingEvents)
      .where(
        and(
          scoped(scope).where(postingEvents),
          notExists(
            tx
              .select({ id: journals.id })
              .from(journals)
              .where(
                and(
                  eq(journals.tenantId, postingEvents.tenantId),
                  eq(journals.organizationId, postingEvents.organizationId),
                  eq(journals.postingEventId, postingEvents.id),
                  eq(journals.generation, generation),
                ),
              ),
          ),
          notExists(
            tx
              .select({ id: postingExceptions.id })
              .from(postingExceptions)
              .where(
                and(
                  eq(postingExceptions.tenantId, postingEvents.tenantId),
                  eq(postingExceptions.organizationId, postingEvents.organizationId),
                  eq(postingExceptions.postingEventId, postingEvents.id),
                  eq(postingExceptions.generation, generation),
                ),
              ),
          ),
          ...(after ? [after] : []),
        ),
      )
      .orderBy(asc(orderDate), asc(postingEvents.createdAt), asc(postingEvents.id))
      .limit(limit ?? 2_147_483_647);
  }
}

class GoLiveRefused extends Error {}

class GoLiveNotClean extends Error {
  constructor(
    readonly generation: number,
    readonly tieOuts: Awaited<ReturnType<GlTieOutService['runAll']>>,
    readonly eventCount: number,
    readonly journalCount: number,
    readonly exceptionCount: number,
  ) {
    super(`Generation ${generation} is not clean`);
  }
}
