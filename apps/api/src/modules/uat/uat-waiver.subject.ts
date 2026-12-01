// ApprovalsService.act holds the audit lock before onDecided locks the project. It has no
// 40P01 retry: a concurrent project write may abort this whole decision. dbBusyKindOf(error)
// then returns 'deadlock' and the caller can retry the approval with its original key.
import type { ReferenceName } from '@bos/contracts';
import {
  projects,
  projectClosureChecklists,
  scoped,
  uatObservations,
  uatWaiverObservations,
  uatWaivers,
} from '@bos/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AuditService } from '../../platform/audit/audit.service';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import { UAT_WAIVER_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import type { ApprovalSubject } from '../approvals/requests.service';
import type { ProjectsLifecycleService } from '../projects/projects-lifecycle.service';
import type { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { triggerUatBilling } from './uat-billing';
import { acceptedSessions, conflict, hasCritical, loadSession, missing } from './uat-store';

export class UatWaiverApprovalSubject implements ApprovalSubject {
  readonly documentType = UAT_WAIVER_DOCUMENT_TYPE;
  constructor(
    private readonly lifecycle: ProjectsLifecycleService,
    private readonly sales: SalesOrdersService,
    private readonly audit: AuditService,
  ) {}
  async onDecided(tx: DbTransaction, id: string, outcome: 'approved' | 'returned' | 'rejected') {
    const { scope, actorId } = await readTxContext(tx);
    const actor = { kind: 'user' as const, id: actorId, correlationId: id };
    const predicate = scoped(scope).where(uatWaivers, eq(uatWaivers.id, id));
    const [head] = await tx
      .select({ sessionId: uatWaivers.uatSessionId })
      .from(uatWaivers)
      .where(predicate);
    if (!head) throw missing();
    const { project, session } = await loadSession(tx, scope, head.sessionId, true);
    const [waiver] = await tx.select().from(uatWaivers).where(predicate).for('no key update');
    if (!waiver || waiver.status !== 'pending' || !waiver.approvalRequestId)
      throw conflict('invalid_transition', 'Waiver is not pending approval');
    const now = new Date();
    const status = outcome === 'returned' ? 'withdrawn' : outcome;
    await tx
      .update(uatWaivers)
      .set({
        status,
        ...(outcome === 'returned' ? {} : { decidedAt: now }),
        updatedAt: now,
        version: waiver.version + 1,
      })
      .where(predicate);
    if (outcome === 'approved') {
      const covered = tx
        .select({ id: uatWaiverObservations.observationId })
        .from(uatWaiverObservations)
        .where(scoped(scope).where(uatWaiverObservations, eq(uatWaiverObservations.waiverId, id)));
      await tx
        .update(uatObservations)
        .set({
          status: 'waived',
          waiverId: id,
          updatedAt: now,
          version: sql`${uatObservations.version}+1`,
        })
        .where(
          scoped(scope).where(
            uatObservations,
            and(
              eq(uatObservations.uatSessionId, session.id),
              eq(uatObservations.status, 'open'),
              inArray(uatObservations.id, covered),
            ),
          ),
        );
    }
    await this.audit.record(tx, {
      action: `uat_waiver.${outcome}`,
      entityType: 'uat_waivers',
      entityId: id,
      before: { status: waiver.status },
      after: { status },
    });
    if (outcome !== 'approved' || (await hasCritical(tx, scope, project.id))) return;
    const waiverApprovalRequestId = waiver.approvalRequestId;
    const sessions = await acceptedSessions(tx, scope, project.id);
    if (!sessions.length) return;
    for (const accepted of sessions)
      await triggerUatBilling(this.sales, tx, scope, actor, project, accepted, {
        waiver: { milestoneId: session.milestoneId, approvalRequestId: waiverApprovalRequestId },
      });
    if (project.status === 'completed' || project.status === 'cancelled') return;
    const [open] = await tx
      .select({ id: projectClosureChecklists.id })
      .from(projectClosureChecklists)
      .where(
        scoped(scope).where(
          projectClosureChecklists,
          and(
            eq(projectClosureChecklists.projectId, project.id),
            eq(projectClosureChecklists.item, 'uat_signed_off'),
            eq(projectClosureChecklists.state, 'open'),
          ),
        ),
      );
    if (open)
      await this.lifecycle.markClosureItemWaived(tx, scope, actor, {
        projectId: project.id,
        waiverApprovalRequestId,
      });
  }
  async link(tx: DbTransaction, id: string) {
    const { scope } = await readTxContext(tx);
    const [w] = await tx
      .select({ projectId: uatWaivers.projectId })
      .from(uatWaivers)
      .where(scoped(scope).where(uatWaivers, eq(uatWaivers.id, id)));
    return w ? `/projects/${w.projectId}/uat` : undefined;
  }
  async referenceNames(q: Db, scope: TxScope, snapshot: unknown): Promise<ReferenceName[]> {
    const id = (snapshot as { projectId?: unknown } | null)?.projectId;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
      return [];
    const [p] = await q
      .select({ id: projects.id, code: projects.code, name: projects.name })
      .from(projects)
      .where(scoped(scope).where(projects, eq(projects.id, id)));
    return p ? [{ id: p.id, name: `${p.code} ${p.name}` }] : [];
  }
  onCancelled(tx: DbTransaction, id: string) {
    return this.onDecided(tx, id, 'returned');
  }
}
