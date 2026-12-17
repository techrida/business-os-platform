import { PerformanceCaller } from '../../performance.caller';
import {
  buildServices,
  inOwnerTx,
  makeDbNotify,
  type ReviewWorld,
} from '../../reviews/test/harness';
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
  await inOwnerTx(
    w,
    async (client) => {
      await client.query(
        'UPDATE app.performance_cycles SET status = $2, closed_at = $3 WHERE id = $1',
        [w.cycleId, status, status === 'closed' ? (closedAt ?? new Date().toISOString()) : null],
      );
    },
    'h26-test',
  );
}

export function buildModeration(w: ReviewWorld, caller: PerformanceCaller, clock: () => Date) {
  const base = buildServices(w, caller, clock);
  const finaliser = new PerformanceFinaliseService(base.audit);
  const releaser = new PerformanceReleaseService(makeDbNotify(w.scopeA), base.employeesService);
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
    notifyRows: base.notifyRows,
    auditRows,
  };
}
