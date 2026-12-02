import { compareDecimal } from '@bos/contracts';
import { billingScheduleLines as lines, projectMilestones as milestones, scoped } from '@bos/db';
import { and, eq, inArray, lte, ne, sql, sum } from 'drizzle-orm';
import type { Actor, DbTransaction as Tx, TxScope } from '../../platform/db/tx';
import type { ProjectRow } from '../projects/project-lock';
import type { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { invalid, type Session } from './uat-store';

function linkedLines(tx: Tx, scope: TxScope, orderId: string) {
  return tx
    .select({ milestoneId: milestones.id, seq: lines.seq, amountNpr: lines.amountNpr })
    .from(milestones)
    .innerJoin(
      lines,
      scoped(scope).where(
        lines,
        and(
          eq(lines.salesOrderId, orderId),
          eq(lines.salesOrderId, milestones.salesOrderId),
          eq(lines.seq, milestones.salesOrderScheduleLineSeq),
        ),
      ),
    );
}
export async function waiverAmount(tx: Tx, scope: TxScope, project: ProjectRow, session: Session) {
  // D-P5-12 uses contract value. For projects without one, fall back to unblocked billing.
  if (compareDecimal(project.contractValueNpr, '0') > 0 || !project.salesOrderId)
    return project.contractValueNpr;
  if (session.milestoneId) {
    const [line] = await linkedLines(tx, scope, project.salesOrderId).where(
      scoped(scope).where(
        milestones,
        and(eq(milestones.id, session.milestoneId), eq(milestones.projectId, project.id)),
      ),
    );
    if (line) return line.amountNpr;
  }
  const [remaining] = await tx
    .select({ amount: sum(lines.amountNpr) })
    .from(lines)
    .where(
      scoped(scope).where(
        lines,
        and(
          eq(lines.salesOrderId, project.salesOrderId),
          inArray(lines.status, ['planned', 'billable']),
        ),
      ),
    );
  return remaining?.amount ?? project.contractValueNpr;
}
export async function plannedUatLines(
  tx: Tx,
  scope: TxScope,
  project: ProjectRow,
  session: Session,
  acceptedBy?: Date,
) {
  if (!project.salesOrderId) return [];
  return linkedLines(tx, scope, project.salesOrderId)
    .where(
      scoped(scope).where(
        milestones,
        and(
          eq(milestones.projectId, project.id),
          eq(lines.status, 'planned'),
          eq(lines.trigger, 'uat'),
          session.milestoneId ? eq(milestones.id, session.milestoneId) : undefined,
          acceptedBy ? lte(milestones.createdAt, acceptedBy) : undefined,
        ),
      ),
    )
    .orderBy(lines.seq);
}

export const signOffEvidenceRequired = () =>
  invalid('sign_off_evidence_required', 'Billing requires signed acceptance evidence');

export async function triggerUatBilling(
  sales: SalesOrdersService,
  tx: Tx,
  scope: TxScope,
  actor: Actor,
  project: ProjectRow,
  session: Session,
  deferred?: { waiver?: { milestoneId: string | null; approvalRequestId: string } },
) {
  if (!project.salesOrderId) return;
  const waiver = deferred?.waiver;
  const candidates = await plannedUatLines(
    tx,
    scope,
    project,
    session,
    deferred ? (session.signedOffAt ?? undefined) : undefined,
  );
  const evidenceDocumentIds = session.signedDocumentId ? [session.signedDocumentId] : [];
  for (const { milestoneId, seq } of candidates) {
    const input =
      waiver && (waiver.milestoneId === null || waiver.milestoneId === milestoneId)
        ? { trigger: 'waiver_approved' as const, waiverApprovalRequestId: waiver.approvalRequestId }
        : { trigger: 'uat_sign_off' as const, waiverApprovalRequestId: null };
    if (input.trigger === 'uat_sign_off' && !evidenceDocumentIds.length) {
      if (deferred) continue;
      throw signOffEvidenceRequired();
    }
    const idempotencyKey =
      input.trigger === 'waiver_approved'
        ? `uat-waiver:${session.id}:${milestoneId}:${input.waiverApprovalRequestId}`
        : `uat-sign-off:${session.id}:${milestoneId}`;
    await sales.markBillableFromDelivery(tx, scope, actor, {
      ...input,
      salesOrderId: project.salesOrderId,
      scheduleLineSeq: seq,
      projectId: project.id,
      milestoneId,
      evidenceDocumentIds,
      idempotencyKey,
    });
    const now = new Date();
    await tx
      .update(milestones)
      .set({
        billingStatus: 'billable',
        billableMarkedAt: now,
        version: sql`${milestones.version}+1`,
        updatedAt: now,
      })
      .where(
        scoped(scope).where(
          milestones,
          and(eq(milestones.id, milestoneId), ne(milestones.billingStatus, 'billable')),
        ),
      );
  }
}
