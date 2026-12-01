// BudgetsService (P5-U3 B1-B5, US-208, D-P5-09/10): the HTTP-facing budget commands and reads of a project. The writes
// themselves are budget-writes.ts (shared with the approval subject and the change-request path); this service adds
// who may call them and the transaction around them.
// Serves the NFRs:
// - "deny by default": staff only; a project the caller cannot read (project.budget.read on the project as a record,
//   its manager the `own` owner) is a 404, one they read but may not change (project.budget.write / submit) a 403.
//   So the project's PM and the holders of those grants with scope `all` write and submit;
// - "lock order" (P7): every transaction locks the project first, with the lazy audit lock and the 40P01 retry
//   (withProjectTx), and maps the budget triggers to the same codes as the pre-checks (pg-errors.ts);
// - "every change is audited": budget-writes.ts records before/after in the same transaction;
// - submit is idempotent on its key (withIdempotency).
import {
  type CreateProjectBudgetBody,
  type Permission,
  type ProjectBudgetDto,
  type ProjectBudgetDraft,
} from '@bos/contracts';
import { projectBudgets, projects, scoped } from '@bos/db';
import { ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { type Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { ApprovalsService } from '../approvals/requests.service';
import {
  budgetLinesOf,
  budgetNotFound,
  budgetsOfProject,
  createBudgetDraft,
  lockBudget,
  replaceBudgetLines,
  submitBudgetForApproval,
  type BudgetLineRow,
  type BudgetRow,
} from './budget-writes';
import { lockProject, projectNotFound, withProjectTx, type ProjectRow } from './project-lock';
import { ProjectsCaller } from './projects.caller';
import { PROJECTS_CLOCK } from './projects-lifecycle.service';

const forbidden = (reason: string) =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

/** Staff only: budgets are internal figures. */
function assertStaff(p: Principal): void {
  if (p.orgKind !== 'staff') throw forbidden('no_permission');
}

/** The project as a record: its manager is the `own` owner. */
const refOf = (row: ProjectRow) => ({
  tenantId: row.tenantId,
  organizationId: row.organizationId,
  ownerUserId: row.projectManagerUserId,
});

/** A project whose budget the caller cannot read is a 404; one they read but may not `action` on is a 403. */
function assertOnProject(p: Principal, action: Permission, row: ProjectRow): void {
  if (!can(p, 'project.budget.read', refOf(row)).allowed) throw projectNotFound();
  if (action === 'project.budget.read') return;
  const d = can(p, action, refOf(row));
  if (!d.allowed) throw forbidden(d.reason);
}

/** Hundredths of a two-place decimal string (signed). */
function hundredths(value: string): bigint {
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const h = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -h : h;
}

function signedMoney(h: bigint): string {
  const negative = h < 0n;
  const abs = negative ? -h : h;
  return `${negative ? '-' : ''}${(abs / 100n).toString()}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/**
 * The version a budget's variance is measured against (B5): none for the baseline; for an approved or superseded
 * revision, the version it superseded; for any other revision, the approved version in force.
 */
function varianceBase(budget: BudgetRow, all: readonly BudgetRow[]): BudgetRow | undefined {
  if (budget.kind === 'baseline') return undefined;
  if (budget.status === 'approved' || budget.status === 'superseded') {
    return all.find((b) => b.supersededByBudgetId === budget.id);
  }
  return all.find((b) => b.status === 'approved' && b.id !== budget.id);
}

export function budgetDtoOf(
  budget: BudgetRow,
  lines: readonly BudgetLineRow[],
  all: readonly BudgetRow[],
): ProjectBudgetDto {
  const base = varianceBase(budget, all);
  return {
    id: budget.id,
    projectId: budget.projectId,
    kind: budget.kind,
    revisionNo: budget.revisionNo,
    status: budget.status,
    currency: budget.currency,
    lines: lines.map((l) => ({
      category: l.category,
      description: l.description,
      amount: l.amount,
      nprEquivalent: l.nprEquiv,
    })),
    total: budget.totalAmount,
    totalNpr: budget.totalNprEquiv,
    varianceNpr:
      base === undefined
        ? null
        : signedMoney(hundredths(budget.totalNprEquiv) - hundredths(base.totalNprEquiv)),
    approvalRequestId: budget.approvalRequestId,
    approvedAt: budget.approvedAt?.toISOString() ?? null,
    reason: budget.reason,
    version: budget.version,
  };
}

@Injectable()
export class BudgetsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: ProjectsCaller,
    private readonly approvals: ApprovalsService,
    @Optional()
    @Inject(PROJECTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** A new draft baseline (revision 0) or revision (1..n, with a reason) of the project's budget (B1). */
  async create(projectId: string, body: CreateProjectBudgetBody): Promise<ProjectBudgetDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, projectId);
      assertOnProject(p, 'project.budget.write', project);
      const { budget, lines } = await createBudgetDraft(
        tx,
        scope,
        actor,
        { audit: this.audit, now: this.clock() },
        { projectId, kind: body.kind, budget: body.budget, reason: body.reason },
      );
      return this.dto(tx, scope, budget, lines);
    });
  }

  /** Replaces a draft version's lines (409 budget_not_editable unless it is a draft). */
  async update(
    budgetId: string,
    body: { expectedVersion: number; budget: ProjectBudgetDraft },
  ): Promise<ProjectBudgetDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const { project } = await lockBudget(tx, scope, budgetId);
      assertOnProject(p, 'project.budget.write', project);
      const { budget, lines } = await replaceBudgetLines(
        tx,
        scope,
        actor,
        { audit: this.audit, now: this.clock() },
        { budgetId, budget: body.budget, expectedVersion: body.expectedVersion },
      );
      return this.dto(tx, scope, budget, lines);
    });
  }

  /** Submits a draft version to the project_budget workflow (B2, B3); idempotent on the key. */
  async submit(
    budgetId: string,
    body: { expectedVersion: number },
    idempotencyKey: string,
  ): Promise<ProjectBudgetDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const { project } = await lockBudget(tx, scope, budgetId);
      assertOnProject(p, 'project.budget.submit', project);
      const result = await withIdempotency(
        tx,
        {
          command: 'project_budget.submit',
          key: idempotencyKey,
          body: { budgetId, ...body },
        },
        async () => {
          const budget = await submitBudgetForApproval(
            tx,
            scope,
            actor,
            { audit: this.audit, approvals: this.approvals, now: this.clock() },
            { budgetId, submittedByUserId: p.userId, expectedVersion: body.expectedVersion },
          );
          return {
            status: 200,
            response: await this.dto(tx, scope, budget, await budgetLinesOf(tx, scope, budgetId)),
          };
        },
      );
      return result.response;
    });
  }

  /** Every version of the project's budget, in revision order. */
  async list(projectId: string): Promise<ProjectBudgetDto[]> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [project] = await tx
          .select()
          .from(projects)
          .where(scoped(scope).where(projects, eq(projects.id, projectId)));
        if (project === undefined) throw projectNotFound();
        assertOnProject(p, 'project.budget.read', project);
        const all = await budgetsOfProject(tx, scope, projectId);
        const out: ProjectBudgetDto[] = [];
        for (const b of all) out.push(budgetDtoOf(b, await budgetLinesOf(tx, scope, b.id), all));
        return out;
      },
      READ_ONLY,
    );
  }

  /** One budget version. */
  async get(budgetId: string): Promise<ProjectBudgetDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [budget] = await tx
          .select()
          .from(projectBudgets)
          .where(scoped(scope).where(projectBudgets, eq(projectBudgets.id, budgetId)));
        if (budget === undefined) throw budgetNotFound();
        const [project] = await tx
          .select()
          .from(projects)
          .where(scoped(scope).where(projects, eq(projects.id, budget.projectId)));
        if (project === undefined) throw budgetNotFound();
        if (!can(p, 'project.budget.read', refOf(project)).allowed) throw budgetNotFound();
        return this.dto(tx, scope, budget, await budgetLinesOf(tx, scope, budget.id));
      },
      READ_ONLY,
    );
  }

  private async dto(
    tx: DbTransaction,
    scope: TxScope,
    budget: BudgetRow,
    lines: readonly BudgetLineRow[],
  ): Promise<ProjectBudgetDto> {
    return budgetDtoOf(budget, lines, await budgetsOfProject(tx, scope, budget.projectId));
  }
}
