// The project_cancellation approval subject (P5-U3 P5, X1, X2, US-207): what a decided cancellation request does to its
// project, in the deciding transaction (ApprovalsService.act), so the decision and its effect commit or roll back
// together. The document id is the project's id; the reason is the one frozen in the request's snapshot
// (ProjectsLifecycleService.requestCancellation). Approved cancels the project through the lifecycle service
// (cancelFromApproval: cancelled_at, cancel_reason, cancel_approval_request_id, and held_at / hold_reason cleared in the
// same UPDATE); a project that is completed or already cancelled is refused 409 invalid_transition, never silently
// skipped. Returned and rejected leave the project as it was and only record the decision; with the request no longer
// pending, the X2 freeze on the project's other moves lifts.
// Lock order (X5): act() already holds the request row and the tenant audit lock when onDecided runs; the project row
// is locked after them, the opposite of withProjectTx's order. A concurrent project write can therefore deadlock with
// a decision; Postgres aborts one of them (40P01) and act() does not retry it: the approver retries.
import type { ReferenceName } from '@bos/contracts';
import { approvalRequests, projects, scoped } from '@bos/db';
import { ConflictException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';

import type { AuditService } from '../../platform/audit/audit.service';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import type { ApprovalSubject } from '../approvals/requests.service';
import { mapProjectDbError } from './pg-errors';
import { lockProject } from './project-lock';
import {
  PROJECT_CANCELLATION_DOCUMENT_TYPE,
  type ProjectsLifecycleService,
} from './projects-lifecycle.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AUDIT_ENTITY = 'projects';

type CancellationOutcome = 'approved' | 'returned' | 'rejected';

export class ProjectCancellationSubject implements ApprovalSubject {
  readonly documentType = PROJECT_CANCELLATION_DOCUMENT_TYPE;

  constructor(
    private readonly lifecycle: Pick<ProjectsLifecycleService, 'cancelFromApproval'>,
    private readonly audit: AuditService,
  ) {}

  async onDecided(
    tx: DbTransaction,
    projectId: string,
    outcome: CancellationOutcome,
  ): Promise<void> {
    const ctx = await readTxContext(tx);
    const { scope } = ctx;
    // act() has already written the decision on the request row, so the request deciding now is the latest one of
    // this project in that outcome.
    const request = await this.decidedRequest(tx, scope, projectId, outcome);
    const actor: Actor = {
      kind: ctx.actorKind as Actor['kind'],
      id: ctx.actorId,
      correlationId: `approval:${request.id}`,
    };
    try {
      if (outcome === 'approved') {
        await this.lifecycle.cancelFromApproval(tx, scope, actor, {
          projectId,
          approvalRequestId: request.id,
          reason: reasonOf(request.snapshot),
        });
        return;
      }
      // P7: an audited write about a project locks the project row first.
      const row = await lockProject(tx, scope, projectId);
      // X2: a completed or cancelled project is refused whatever the outcome (only direct SQL can get here, since
      // the pending request froze every other move).
      if (row.status === 'completed' || row.status === 'cancelled') {
        throw new ConflictException({
          code: 'invalid_transition',
          message: `A ${row.status} project cannot have a cancellation decided`,
        });
      }
      await this.audit.record(tx, {
        action: `project.cancellation_${outcome}`,
        entityType: AUDIT_ENTITY,
        entityId: row.id,
        meta: { approvalRequestId: request.id, status: row.status },
      });
    } catch (error) {
      // A trigger refusing the write answers with the same code as the pre-checks (pg-errors.ts).
      mapProjectDbError(error);
    }
  }

  /** The project's page. */
  link(_tx: DbTransaction, projectId: string): string {
    return `/projects/${projectId}`;
  }

  /** The project the frozen snapshot names, by its code and name. */
  async referenceNames(q: Db, scope: TxScope, snapshot: unknown): Promise<ReferenceName[]> {
    const projectId = (snapshot as { projectId?: unknown } | null)?.projectId;
    if (typeof projectId !== 'string' || !UUID.test(projectId)) return [];
    const [row] = await q
      .select({ id: projects.id, code: projects.code, name: projects.name })
      .from(projects)
      .where(scoped(scope).where(projects, eq(projects.id, projectId)));
    return row === undefined ? [] : [{ id: row.id, name: `${row.code} ${row.name}` }];
  }

  /** The module cancels no cancellation request itself, so there is nothing to undo. */
  onCancelled(_tx: DbTransaction, _documentId: string, _reason: string): Promise<void> {
    return Promise.resolve();
  }

  private async decidedRequest(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    outcome: CancellationOutcome,
  ): Promise<{ id: string; snapshot: unknown }> {
    const t = approvalRequests;
    const [row] = await tx
      .select({ id: t.id, snapshot: t.snapshot })
      .from(t)
      .where(
        scoped(scope).where(
          t,
          and(
            eq(t.documentType, PROJECT_CANCELLATION_DOCUMENT_TYPE),
            eq(t.documentId, projectId),
            eq(t.status, outcome),
          ),
        ),
      )
      .orderBy(desc(t.decidedAt), desc(t.submittedAt))
      .limit(1);
    if (row === undefined) {
      throw new Error(`no ${outcome} project_cancellation request for project ${projectId}`);
    }
    return row;
  }
}

/** The reason frozen in the request's snapshot; a request without one is a bug, not a cancellation to make. */
function reasonOf(snapshot: unknown): string {
  const reason = (snapshot as { reason?: unknown } | null)?.reason;
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new Error('the project_cancellation request snapshot carries no reason');
  }
  return reason;
}
