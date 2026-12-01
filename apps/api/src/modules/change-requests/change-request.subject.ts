// ApprovalsService.act holds the tenant audit lock before onDecided locks the project.
// A concurrent project writer takes these locks in the opposite order. act has no 40P01 retry:
// dbBusyKindOf(error) === 'deadlock' identifies the rolled-back decision.
import type { ReferenceName } from '@bos/contracts';
import { projectChangeRequests, projects, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';

import type { AuditService } from '../../platform/audit/audit.service';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import { CHANGE_REQUEST_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import type { ApprovalSubject } from '../approvals/requests.service';
import { change, lockCr, notice, transition } from './change-request-state';
import type { NotifyService } from '../../platform/notify/notify.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ChangeRequestApprovalSubject implements ApprovalSubject {
  readonly documentType = CHANGE_REQUEST_DOCUMENT_TYPE;

  constructor(
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  async onDecided(tx: DbTransaction, id: string, outcome: 'approved' | 'returned' | 'rejected') {
    const { scope } = await readTxContext(tx);
    const { project, cr } = await lockCr(tx, scope, id);
    if (cr.status !== 'pending_internal_approval')
      throw transition('Change request is not awaiting internal approval');
    const updated = await change(
      tx,
      this.audit,
      cr,
      outcome === 'approved' ? 'internally_approved' : outcome,
      outcome === 'approved'
        ? { status: 'pending_customer_approval', customerDecision: 'pending' }
        : { status: outcome === 'returned' ? 'assessing' : 'rejected' },
    );
    await this.notify.notifyUser(tx, {
      ...notice(updated, outcome),
      userId: project.projectManagerUserId,
    });
  }

  async link(tx: DbTransaction, id: string): Promise<string | undefined> {
    const { scope } = await readTxContext(tx);
    const [row] = await tx
      .select({ projectId: projectChangeRequests.projectId })
      .from(projectChangeRequests)
      .where(scoped(scope).where(projectChangeRequests, eq(projectChangeRequests.id, id)));
    return row === undefined ? undefined : `/projects/${row.projectId}/change-requests`;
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

  // Withdrawal performs the domain update after cancellation.
  onCancelled(_tx: DbTransaction, _documentId: string, _reason: string): Promise<void> {
    return Promise.resolve();
  }
}
