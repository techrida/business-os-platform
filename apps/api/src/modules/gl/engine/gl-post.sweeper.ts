// The poster's queue worker (P7 unit F06): `gl.post.one` posts one event; `gl.post.sweep`, every 60 seconds, posts the
// events of every entity that have no journal in the current generation. No event-number watermark: an event whose
// transaction commits late is still found by "no journal in this generation".
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { organizations, postingRuns } from '@bos/db';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import { type Actor, READ_ONLY, type TxScope } from '../../../platform/db/tx';
import {
  GL_POST_ACTOR_JOB,
  GL_POST_ONE_JOB,
  GL_POST_QUEUE,
  GL_POST_SWEEP_BATCH,
  GL_POST_SWEEP_EVERY_MS,
  GL_POST_SWEEP_JOB,
} from './gl-post.constants';
import { GlPostJobSchema } from './gl-post.nudge';
import { GlPosterService } from './gl-poster.service';
import { readBooks } from './journal-builder';

@Processor(GL_POST_QUEUE)
export class GlPostSweeper extends WorkerHost {
  private readonly log = new Logger(GlPostSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly poster: GlPosterService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === GL_POST_SWEEP_JOB) {
      await this.sweep();
      return;
    }
    if (job.name === GL_POST_ONE_JOB) {
      await this.processOne(job.data);
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown gl post job: ${job.name}`);
  }

  async processOne(data: unknown): Promise<void> {
    const { tenantId, organizationId, postingEventId } = GlPostJobSchema.parse(data);
    await this.poster.postOne({ tenantId, organizationId }, postingEventId);
  }

  /** Every entity of every tenant (forEachTenant gives only the default one); one bad event never stops the sweep. */
  async sweep(): Promise<void> {
    const result = await this.tenants.forEachTenant(GL_POST_ACTOR_JOB, async (scope, actor) => {
      const orgs = await this.tenants.runInTenant(
        scope,
        actor,
        async (tx) =>
          await tx
            .select({ id: organizations.id })
            .from(organizations)
            .where(eq(organizations.tenantId, scope.tenantId)),
        READ_ONLY,
      );
      for (const { id: organizationId } of orgs) {
        const entity = { tenantId: scope.tenantId, organizationId };
        for (const id of await this.candidates(entity, actor)) {
          try {
            await this.poster.postOne(entity, id);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.log.error(
              `gl post failed: event ${id}: ${message}`,
              error instanceof Error ? error.stack : undefined,
            );
          }
        }
      }
    });
    assertSweepSucceeded(GL_POST_SWEEP_JOB, result);
  }

  /**
   * The entity's events to post this sweep, oldest first, at most GL_POST_SWEEP_BATCH: no journal and no ignored
   * exception in the current generation, not skipped by postOne (no loader, a closed gate), and either no open
   * exception, one whose last attempt is older than the latest change to the rules, roles, links or accounts, or
   * a waiting-parent SOURCE_MISSING whose referenced original now has a non-mirror journal in this generation.
   * That parent check is applied before LIMIT. A missing or foreign-generation parent is not retried.
   */
  async candidates(entity: TxScope, actor: Actor): Promise<string[]> {
    return this.tenants.runInTenant(
      entity,
      actor,
      async (tx) => {
        const books = await readBooks(tx, entity);
        if (books.state === 'setup' || books.generation === 0) return [];
        const [runningRun] = await tx
          .select({ id: postingRuns.id })
          .from(postingRuns)
          .where(
            and(
              eq(postingRuns.tenantId, entity.tenantId),
              eq(postingRuns.organizationId, entity.organizationId),
              eq(postingRuns.status, 'running'),
            ),
          )
          .limit(1);
        if (runningRun !== undefined) return [];
        const s = sql`tenant_id = ${entity.tenantId} AND organization_id = ${entity.organizationId}`;
        const openException = sql`SELECT 1 FROM app.posting_exceptions x WHERE x.tenant_id = pe.tenant_id
          AND x.organization_id = pe.organization_id AND x.posting_event_id = pe.id
          AND x.generation = ${books.generation} AND x.status = 'open'`;
        const parentPosted = sql`SELECT 1 FROM app.posting_exceptions x
          WHERE x.tenant_id = pe.tenant_id AND x.organization_id = pe.organization_id
            AND x.posting_event_id = pe.id AND x.generation = ${books.generation} AND x.status = 'open'
            AND x.code = 'SOURCE_MISSING'
            AND x.detail->>'originalEventId' IS NOT NULL
            AND x.detail->>'originalEventId' <> 'missing'
            AND EXISTS (
              SELECT 1 FROM app.journals j
              WHERE j.tenant_id = pe.tenant_id AND j.organization_id = pe.organization_id
                AND j.generation = ${books.generation}
                AND j.reverses_journal_id IS NULL
                AND j.posting_event_id::text = x.detail->>'originalEventId'
            )`;
        const rows = await tx.execute<{ id: string }>(sql`
          WITH changed AS (
            SELECT greatest(
              (SELECT max(greatest(activated_at, updated_at)) FROM app.posting_rule_sets WHERE ${s}),
              (SELECT max(created_at) FROM app.gl_account_roles WHERE ${s}),
              (SELECT max(updated_at) FROM app.gl_account_links WHERE ${s}),
              (SELECT max(updated_at) FROM app.gl_accounts WHERE ${s})
            ) AS at
          )
          SELECT pe.id FROM app.posting_events pe, changed
          WHERE ${this.poster.unpostedWhere(entity, books)}
            AND ${await this.poster.postableFilter(tx, entity)}
            AND (
              NOT EXISTS (${openException})
              OR EXISTS (${openException} AND x.updated_at < changed.at)
              OR EXISTS (${parentPosted})
            )
          ORDER BY ${this.poster.eventDateSql(entity)}, pe.created_at, pe.id
          LIMIT ${GL_POST_SWEEP_BATCH}`);
        return rows.rows.map((r) => r.id);
      },
      READ_ONLY,
    );
  }
}

/** Registers the one-minute sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class GlPostScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(GL_POST_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      GL_POST_SWEEP_JOB,
      { every: GL_POST_SWEEP_EVERY_MS },
      { name: GL_POST_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
