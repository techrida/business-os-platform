// The project_budget approval subject (P5-U3 B4/B5, US-208, D-P5-09/10): what a decided budget request does to its
// version, in the deciding transaction (ApprovalsService.act), so the decision and its effects commit or roll back
// together. The document id is the budget version's id. The effects are applyBudgetDecision's (budget-writes.ts):
// approved supersedes the version in force and approves this one (an approved baseline stamps the project through
// the lifecycle service), returned goes back to draft, rejected is final. A version that is not pending_approval is
// refused 409, never silently skipped.
// Lock order (X5): act() already holds the request row and the tenant audit lock when onDecided runs; the project and
// budget rows are locked after them, the opposite of withProjectTx's order. A concurrent project write can therefore
// deadlock with a decision; Postgres aborts one of them (40P01) and act() does not retry it: the approver retries.
import type { ReferenceName } from '@bos/contracts';
import { projectBudgets, projects, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';

import type { AuditService } from '../../platform/audit/audit.service';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import { PROJECT_BUDGET_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import type { ApprovalSubject } from '../approvals/requests.service';
import { applyBudgetDecision, type BudgetOutcome } from './budget-writes';
import { mapProjectDbError } from './pg-errors';
import type { ProjectsLifecycleService } from './projects-lifecycle.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ProjectBudgetSubject implements ApprovalSubject {
  readonly documentType = PROJECT_BUDGET_DOCUMENT_TYPE;

  constructor(
    private readonly lifecycle: Pick<ProjectsLifecycleService, 'recordBaselineApproved'>,
    private readonly audit: AuditService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async onDecided(tx: DbTransaction, budgetId: string, outcome: BudgetOutcome): Promise<void> {
    const { scope } = await readTxContext(tx);
    try {
      await applyBudgetDecision(
        tx,
        scope,
        { audit: this.audit, lifecycle: this.lifecycle, now: this.clock() },
        budgetId,
        outcome,
      );
    } catch (error) {
      // A trigger refusing the write answers with the same code as the pre-checks (pg-errors.ts).
      mapProjectDbError(error);
    }
  }

  /** The budget page of the version's project. Undefined (the inbox) when the version is not found. */
  async link(tx: DbTransaction, budgetId: string): Promise<string | undefined> {
    const { scope } = await readTxContext(tx);
    const [row] = await tx
      .select({ projectId: projectBudgets.projectId })
      .from(projectBudgets)
      .where(scoped(scope).where(projectBudgets, eq(projectBudgets.id, budgetId)));
    return row === undefined ? undefined : `/projects/${row.projectId}/budget`;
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

  /** The module cancels no budget request itself, so there is nothing to undo. */
  onCancelled(_tx: DbTransaction, _documentId: string, _reason: string): Promise<void> {
    return Promise.resolve();
  }
}
