import { randomUUID } from 'node:crypto';

import { notifications, performanceReviews, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import { systemActor, withTx, type DbTransaction } from '../../../../platform/db/tx';
import type { NotifyInput, NotifyService } from '../../../../platform/notify/notify.service';
import { EmployeesCaller } from '../../../employees/employees.caller';
import { EmployeesService } from '../../../employees/employees.service';
import { ReportingLineService } from '../../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../../employees/structure/structure-read.service';
import { PerformanceCaller } from '../../performance.caller';
import { buildServices, type ReviewWorld } from '../../reviews/test/harness';
import { PerformanceModerationService } from '../moderation.service';
import { PerformanceFinaliseService } from '../review-finalise.service';
import { PerformanceReleaseService } from '../review-release.service';

export * from '../../reviews/test/harness';

export const DAY20 = (): Date => new Date('2026-12-20T06:00:00Z');

export async function setCycleStatus(
  w: ReviewWorld,
  status: string,
  closedAt?: string | null,
): Promise<void> {
  const client = await w.ownerPool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:h26-test'],
      ['bos.correlation_id', `h26:${randomUUID()}`],
      ['bos.tenant_id', w.scopeA.tenantId],
      ['bos.organization_id', w.scopeA.organizationId],
    ])
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    await client.query(
      'UPDATE app.performance_cycles SET status = $2, closed_at = $3 WHERE id = $1',
      [w.cycleId, status, status === 'closed' ? (closedAt ?? new Date().toISOString()) : null],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function setManagerRating(w: ReviewWorld, rating: string | null): Promise<void> {
  await withTx(w.db, w.scopeA, systemActor('h26-test'), async (tx) => {
    await tx
      .update(performanceReviews)
      .set({ managerRating: rating })
      .where(scoped(w.scopeA).where(performanceReviews, eq(performanceReviews.id, w.reviewId)));
  });
}

export async function setReleasedAt(w: ReviewWorld, iso: string): Promise<void> {
  await withTx(w.db, w.scopeA, systemActor('h26-test'), async (tx) => {
    await tx
      .update(performanceReviews)
      .set({ releasedAt: new Date(iso) })
      .where(scoped(w.scopeA).where(performanceReviews, eq(performanceReviews.id, w.reviewId)));
  });
}

export function buildModeration(w: ReviewWorld, caller: PerformanceCaller, clock: () => Date) {
  const base = buildServices(w, caller, clock);
  const audit = new AuditService(w.db);
  const employeesCaller: EmployeesCaller = caller;
  const reporting = new ReportingLineService();
  const employeesService = new EmployeesService(
    w.db,
    employeesCaller,
    audit,
    new StructureReadService(w.db, employeesCaller, reporting),
  );
  const notify = {
    async notifyUser(tx: DbTransaction, n: NotifyInput) {
      await tx
        .insert(notifications)
        .values({
          tenantId: w.scopeA.tenantId,
          organizationId: w.scopeA.organizationId,
          userId: n.userId,
          title: n.title,
          body: n.body,
          link: n.link,
          dedupeKey: n.dedupeKey,
        })
        .onConflictDoNothing();
    },
  };
  const finaliser = new PerformanceFinaliseService(audit);
  const releaser = new PerformanceReleaseService(
    notify as unknown as NotifyService,
    employeesService,
  );
  const moderation = new PerformanceModerationService(
    w.db,
    caller,
    base.reviews,
    finaliser,
    releaser,
  );
  const auditRows = async (
    action: string,
  ): Promise<{ entityId: string; meta: Record<string, unknown> | null }[]> => {
    const result = await w.ownerPool.query<{
      entity_id: string;
      meta: Record<string, unknown> | null;
    }>(
      `SELECT entity_id, meta FROM audit.audit_events
       WHERE tenant_id = $1 AND organization_id = $2 AND action = $3 AND entity_type = 'performance_reviews'
       ORDER BY occurred_at`,
      [w.scopeA.tenantId, w.scopeA.organizationId, action],
    );
    return result.rows.map(({ entity_id, meta }) => ({ entityId: entity_id, meta }));
  };
  return {
    reviews: base.reviews,
    parts: base.parts,
    goals: base.goals,
    moderation,
    finaliser,
    releaser,
    notifyRows: base.notifyRows,
    auditRows,
  };
}
