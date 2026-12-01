// The in-transaction writes of project budgets (P5-U3 B1-B6, US-208, D-P5-09/10): THE ONLY writer of
// app.project_budgets and app.project_budget_lines. Plain functions over the caller's transaction (no DI) so that
// BudgetsService (HTTP), ProjectBudgetSubject (the approval decision) and the change-request path
// (applyApprovedCrPlanAndBudgetRevision, B6) share one implementation.
// Rules kept here:
// - lock order (P7, 0224): every function locks the project row FOR NO KEY UPDATE first (lockProject), then the
//   budget row(s) FOR NO KEY UPDATE, before its first child or audited write. The caller owns the 40P01 retry
//   (withProjectTx) and the mapping of constraints deferred to its COMMIT (mapProjectDbError);
// - amounts: the API prices a version itself (priceBudget): the rate is NPR per unit (1 for NPR, else the project's
//   fx_rate), total_npr_equiv = round(total_amount * fx_rate, 2) (project_budgets_npr_check), and each line's NPR
//   equivalent is its amount at that rate with the rounding spread so the lines sum exactly to the NPR total, each
//   within one paisa of its exact value (project_budget_check_totals). The NPR figures of the body are not trusted;
//   the schema only checked that they add up;
// - a version is created as a draft (revision 0 = the one baseline; revisions 1..n need an approved baseline and a
//   reason), edited only as a draft, submitted to the `project_budget` workflow, and decided there: approved
//   (superseding the version in force first, in the same transaction), returned (back to draft) or rejected (a line
//   edit reopens it as a draft, as its revision number is never reused).
import {
  ProjectBudgetApprovalFactsSchema,
  WorkflowSpecSchema,
  decimalToHundredths,
  type BudgetKind,
  type ProjectBudgetDraft,
} from '@bos/contracts';
import { projectBudgetLines, projectBudgets, scoped } from '@bos/db';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, gt, inArray, ne, sql } from 'drizzle-orm';

import type { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';
import { PROJECT_BUDGET_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import type { ApprovalsService } from '../approvals/requests.service';
import { lockProject, type ProjectRow } from './project-lock';
import type { ProjectsLifecycleService } from './projects-lifecycle.service';

export { PROJECT_BUDGET_DOCUMENT_TYPE };

export type BudgetRow = typeof projectBudgets.$inferSelect;
export type BudgetLineRow = typeof projectBudgetLines.$inferSelect;
export type BudgetOutcome = 'approved' | 'returned' | 'rejected';

/** The audit entity of a budget version (the table name, as the cost-redaction rules know it). */
export const BUDGET_AUDIT_ENTITY = 'project_budgets';

const conflict = (code: string, message: string) => new ConflictException({ code, message });
const unprocessable = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });
export const budgetNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Project budget not found' });
const staleVersion = () =>
  new ConflictException('This record was changed by someone else; reload it and try again');

/** created_by and the like are uuid FKs to app.users; a system actor is recorded as NULL. */
const userIdOf = (actor: Actor): string | null => (actor.kind === 'user' ? actor.id : null);

// ------------------------------------------------------------------------------------------------ pricing

const RATE_SCALE = 1_000_000n;

/** A non-negative decimal string with up to `places` fraction digits, as an integer of that scale. */
function scaled(value: string, places: number): bigint {
  const [whole = '0', fraction = ''] = value.trim().split('.');
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction) || fraction.length > places) {
    throw new Error(`not a decimal of at most ${places} places: ${value}`);
  }
  return BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, '0') || '0');
}

/** Hundredths as a two-place decimal string (never negative here). */
function money(hundredths: bigint): string {
  return `${(hundredths / 100n).toString()}.${(hundredths % 100n).toString().padStart(2, '0')}`;
}

export interface PricedBudgetLine {
  lineNo: number;
  category: ProjectBudgetDraft['lines'][number]['category'];
  description: string;
  amount: string;
  nprEquiv: string;
}

export interface PricedBudget {
  currency: ProjectBudgetDraft['currency'];
  fxRate: string;
  total: string;
  totalNpr: string;
  lines: PricedBudgetLine[];
}

/**
 * Prices a draft at `fxRate` (NPR per unit, six places): the total is the sum of the line amounts, the NPR total is
 * round(total * rate, 2), and the NPR equivalents are the floors of each amount * rate plus one paisa for the lines
 * with the largest remainders until they sum to the NPR total (largest remainder), so every line stays within one
 * paisa of its exact value.
 */
export function priceBudget(draft: ProjectBudgetDraft, fxRate: string): PricedBudget {
  const rate = scaled(fxRate, 6);
  if (rate <= 0n) throw new Error('the budget rate must be positive');
  const amounts = draft.lines.map((l) => decimalToHundredths(l.amount));
  if (amounts.some((a) => a < 0n)) {
    throw unprocessable('invalid_budget', 'A budget line cannot be negative');
  }
  const exact = amounts.map((a) => a * rate);
  const floors = exact.map((p) => p / RATE_SCALE);
  const total = amounts.reduce((s, a) => s + a, 0n);
  const totalNpr = (total * rate + RATE_SCALE / 2n) / RATE_SCALE;
  let missing = totalNpr - floors.reduce((s, f) => s + f, 0n);
  const order = exact
    .map((p, i) => ({ i, rem: p % RATE_SCALE }))
    .filter((x) => x.rem > 0n)
    .sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  const npr = [...floors];
  for (const { i } of order) {
    if (missing <= 0n) break;
    npr[i] = (npr[i] ?? 0n) + 1n;
    missing -= 1n;
  }
  if (missing !== 0n) throw new Error('budget rounding did not converge');
  return {
    currency: draft.currency,
    fxRate,
    total: money(total),
    totalNpr: money(totalNpr),
    lines: draft.lines.map((l, i) => ({
      lineNo: i + 1,
      category: l.category,
      description: l.description.trim(),
      amount: money(amounts[i] ?? 0n),
      nprEquiv: money(npr[i] ?? 0n),
    })),
  };
}

/**
 * The rate of a budget in `currency` for this project: 1 for NPR, else the project's own rate when the budget is in
 * the project's currency. Any other currency has no agreed rate here: 422 budget_currency_mismatch.
 */
export function budgetRateOf(
  project: ProjectRow,
  currency: ProjectBudgetDraft['currency'],
): string {
  if (currency === 'NPR') return '1';
  if (currency === project.currency) return project.fxRate;
  throw unprocessable(
    'budget_currency_mismatch',
    `A budget is in NPR or in the project's currency (${project.currency})`,
  );
}

// ------------------------------------------------------------------------------------------------- reads

/** What an audit row keeps of a budget version. */
export function budgetSnapshot(row: BudgetRow): Record<string, unknown> {
  return {
    projectId: row.projectId,
    kind: row.kind,
    revisionNo: row.revisionNo,
    status: row.status,
    currency: row.currency,
    fxRate: row.fxRate,
    totalAmount: row.totalAmount,
    totalNprEquiv: row.totalNprEquiv,
    reason: row.reason,
    approvalRequestId: row.approvalRequestId,
    supersededByBudgetId: row.supersededByBudgetId,
    version: row.version,
  };
}

const lineSnapshot = (
  l: Pick<BudgetLineRow, 'lineNo' | 'category' | 'description' | 'amount' | 'nprEquiv'>,
) => ({
  lineNo: l.lineNo,
  category: l.category,
  description: l.description,
  amount: l.amount,
  nprEquiv: l.nprEquiv,
});

/** The lines of a budget, in line order. */
export function budgetLinesOf(
  tx: DbTransaction,
  scope: TxScope,
  budgetId: string,
): Promise<BudgetLineRow[]> {
  return tx
    .select()
    .from(projectBudgetLines)
    .where(scoped(scope).where(projectBudgetLines, eq(projectBudgetLines.budgetId, budgetId)))
    .orderBy(asc(projectBudgetLines.lineNo));
}

/**
 * Locks a budget the 0224 way: its project first (lockProject, FOR NO KEY UPDATE), then the budget row FOR NO KEY
 * UPDATE. The project id is read unlocked first; it never changes (project_budgets_guard keeps the row's identity).
 * 404 when the entity has no such budget.
 */
export async function lockBudget(
  tx: DbTransaction,
  scope: TxScope,
  budgetId: string,
): Promise<{ project: ProjectRow; budget: BudgetRow }> {
  const [head] = await tx
    .select({ projectId: projectBudgets.projectId })
    .from(projectBudgets)
    .where(scoped(scope).where(projectBudgets, eq(projectBudgets.id, budgetId)));
  if (head === undefined) throw budgetNotFound();
  const project = await lockProject(tx, scope, head.projectId);
  const [budget] = await tx
    .select()
    .from(projectBudgets)
    .where(scoped(scope).where(projectBudgets, eq(projectBudgets.id, budgetId)))
    .for('no key update');
  if (budget === undefined) throw budgetNotFound();
  return { project, budget };
}

/** One budget UPDATE guarded by its current status; 409 when another writer moved it first. */
async function updateBudget(
  tx: DbTransaction,
  scope: TxScope,
  row: BudgetRow,
  set: Partial<typeof projectBudgets.$inferInsert>,
  now: Date,
): Promise<BudgetRow> {
  const [updated] = await tx
    .update(projectBudgets)
    .set({ ...set, version: sql`${projectBudgets.version} + 1`, updatedAt: now })
    .where(
      scoped(scope).where(
        projectBudgets,
        and(eq(projectBudgets.id, row.id), eq(projectBudgets.status, row.status)),
      ),
    )
    .returning();
  if (updated === undefined) throw staleVersion();
  return updated;
}

async function insertLines(
  tx: DbTransaction,
  scope: TxScope,
  budgetId: string,
  priced: PricedBudget,
): Promise<BudgetLineRow[]> {
  return tx
    .insert(projectBudgetLines)
    .values(
      priced.lines.map((l) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        budgetId,
        lineNo: l.lineNo,
        category: l.category,
        description: l.description,
        amount: l.amount,
        nprEquiv: l.nprEquiv,
      })),
    )
    .returning();
}

function assertProjectOpen(project: ProjectRow): void {
  if (project.status === 'completed' || project.status === 'cancelled') {
    throw conflict('project_closed', `The budget of a ${project.status} project cannot change`);
  }
}

// ------------------------------------------------------------------------------------------------ writes

export interface BudgetWriteDeps {
  audit: AuditService;
  now: Date;
}

export interface CreateBudgetDraftInput {
  projectId: string;
  kind: BudgetKind;
  budget: ProjectBudgetDraft;
  /** Required (non-blank) for a revision: why the approved budget changes. */
  reason?: string | null | undefined;
}

/**
 * A new draft version of the project's budget (B1): the baseline is revision 0 and is made once; a revision is the
 * next number and needs an approved baseline and a reason. 409 project_closed for a completed or cancelled project,
 * 409 budget_baseline_exists, 409 budget_baseline_not_approved, 422 budget_reason_required.
 */
export async function createBudgetDraft(
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  deps: BudgetWriteDeps,
  input: CreateBudgetDraftInput,
): Promise<{ budget: BudgetRow; lines: BudgetLineRow[] }> {
  const project = await lockProject(tx, scope, input.projectId);
  assertProjectOpen(project);
  const versions = await tx
    .select({
      kind: projectBudgets.kind,
      status: projectBudgets.status,
      revisionNo: projectBudgets.revisionNo,
    })
    .from(projectBudgets)
    .where(scoped(scope).where(projectBudgets, eq(projectBudgets.projectId, project.id)));
  const reason = input.reason?.trim() ?? '';
  let revisionNo = 0;
  if (input.kind === 'baseline') {
    if (versions.some((v) => v.kind === 'baseline')) {
      throw conflict('budget_baseline_exists', 'The project already has its baseline budget');
    }
  } else {
    if (reason.length === 0) {
      throw unprocessable('budget_reason_required', 'A budget revision needs a reason');
    }
    const baselineApproved = versions.some(
      (v) => v.kind === 'baseline' && (v.status === 'approved' || v.status === 'superseded'),
    );
    if (!baselineApproved) {
      throw conflict(
        'budget_baseline_not_approved',
        'A revision needs an approved baseline budget first',
      );
    }
    revisionNo = Math.max(...versions.map((v) => v.revisionNo)) + 1;
  }
  const priced = priceBudget(input.budget, budgetRateOf(project, input.budget.currency));
  const [budget] = await tx
    .insert(projectBudgets)
    .values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      projectId: project.id,
      kind: input.kind,
      revisionNo,
      currency: priced.currency,
      fxRate: priced.fxRate,
      totalAmount: priced.total,
      totalNprEquiv: priced.totalNpr,
      reason: reason.length > 0 ? reason : null,
      createdBy: userIdOf(actor),
      createdAt: deps.now,
      updatedAt: deps.now,
    })
    .returning();
  if (budget === undefined) throw new Error('the budget insert returned no row');
  const lines = await insertLines(tx, scope, budget.id, priced);
  await deps.audit.record(tx, {
    action: 'project_budget.created',
    entityType: BUDGET_AUDIT_ENTITY,
    entityId: budget.id,
    before: null,
    after: { ...budgetSnapshot(budget), lines: lines.map(lineSnapshot) },
  });
  return { budget, lines };
}

/**
 * Replaces the lines (and currency) of a draft version and re-prices it. A rejected version is first reopened as a
 * draft in the same transaction (audited project_budget.reopened): its revision number stays taken for good, so
 * without this a rejected baseline could never be redone. 409 budget_not_editable for a pending, approved or
 * superseded version; 409 on a stale `expectedVersion`.
 */
export async function replaceBudgetLines(
  tx: DbTransaction,
  scope: TxScope,
  _actor: Actor,
  deps: BudgetWriteDeps,
  input: { budgetId: string; budget: ProjectBudgetDraft; expectedVersion?: number | undefined },
): Promise<{ budget: BudgetRow; lines: BudgetLineRow[] }> {
  const locked = await lockBudget(tx, scope, input.budgetId);
  const { project } = locked;
  if (locked.budget.status !== 'draft' && locked.budget.status !== 'rejected') {
    throw conflict('budget_not_editable', `A ${locked.budget.status} budget cannot change`);
  }
  if (input.expectedVersion !== undefined && input.expectedVersion !== locked.budget.version) {
    throw staleVersion();
  }
  assertProjectOpen(project);
  if (locked.budget.status === 'rejected') {
    const [later] = await tx
      .select({ revisionNo: projectBudgets.revisionNo })
      .from(projectBudgets)
      .where(
        scoped(scope).where(
          projectBudgets,
          and(
            eq(projectBudgets.projectId, project.id),
            gt(projectBudgets.revisionNo, locked.budget.revisionNo),
          ),
        ),
      )
      .limit(1);
    if (later) {
      throw conflict(
        'budget_out_of_date',
        `Revision ${later.revisionNo} came after this one; start a new revision instead`,
      );
    }
  }
  const budget =
    locked.budget.status === 'rejected'
      ? await reopenRejectedBudget(tx, scope, deps, locked.budget)
      : locked.budget;
  const before = await budgetLinesOf(tx, scope, budget.id);
  const priced = priceBudget(input.budget, budgetRateOf(project, input.budget.currency));
  await tx
    .delete(projectBudgetLines)
    .where(scoped(scope).where(projectBudgetLines, eq(projectBudgetLines.budgetId, budget.id)));
  const lines = await insertLines(tx, scope, budget.id, priced);
  const updated = await updateBudget(
    tx,
    scope,
    budget,
    {
      currency: priced.currency,
      fxRate: priced.fxRate,
      totalAmount: priced.total,
      totalNprEquiv: priced.totalNpr,
    },
    deps.now,
  );
  await deps.audit.record(tx, {
    action: 'project_budget.updated',
    entityType: BUDGET_AUDIT_ENTITY,
    entityId: budget.id,
    before: { ...budgetSnapshot(budget), lines: before.map(lineSnapshot) },
    after: { ...budgetSnapshot(updated), lines: lines.map(lineSnapshot) },
  });
  return { budget: updated, lines };
}

/**
 * A rejected version back to a draft, cleared of its submission and decision (project_budgets_submitted_check and
 * project_budgets_rejected_check): editable and submitted afresh, under a new approval request. The rejected request
 * stays as the record of that decision. The caller holds the budget lock.
 */
async function reopenRejectedBudget(
  tx: DbTransaction,
  scope: TxScope,
  deps: BudgetWriteDeps,
  budget: BudgetRow,
): Promise<BudgetRow> {
  const reopened = await updateBudget(
    tx,
    scope,
    budget,
    {
      status: 'draft',
      rejectedAt: null,
      submittedAt: null,
      submittedBy: null,
      approvalRequestId: null,
    },
    deps.now,
  );
  await deps.audit.record(tx, {
    action: 'project_budget.reopened',
    entityType: BUDGET_AUDIT_ENTITY,
    entityId: budget.id,
    before: budgetSnapshot(budget),
    after: budgetSnapshot(reopened),
  });
  return reopened;
}

/** The approvals engine as the budget writes use it. */
export type BudgetApprovals = Pick<ApprovalsService, 'submit' | 'loadDirectory'>;

/** Whether the user holds the Founder role in the acting entity, read from the engine's own directory. */
async function isFounder(
  approvals: BudgetApprovals,
  tx: DbTransaction,
  scope: TxScope,
  userId: string,
): Promise<boolean> {
  const probe = WorkflowSpecSchema.parse({
    documentType: PROJECT_BUDGET_DOCUMENT_TYPE,
    steps: [{ id: 'probe', kind: 'role', role: 'founder', reason: 'role lookup' }],
  });
  const data = await approvals.loadDirectory(tx, scope, probe);
  return (data.roleMembers.get('founder') ?? []).includes(userId);
}

/**
 * Submits a draft version to the `project_budget` workflow (B2): documentId = the budget id, facts {amountNpr =
 * total_npr_equiv, budgetKind, requesterIsFounder, projectId} (every fact the rules read is present, or this throws),
 * the submitter as requester, and the creator and the submitter in separation of duties. A plan nobody may approve is
 * refused 422 no_eligible_approver (the transaction rolls back, so no request is left). The version becomes
 * pending_approval and names its request. 409 budget_not_draft, 409 on a stale `expectedVersion`.
 */
export async function submitBudgetForApproval(
  tx: DbTransaction,
  scope: TxScope,
  _actor: Actor,
  deps: BudgetWriteDeps & { approvals: BudgetApprovals },
  input: { budgetId: string; submittedByUserId: string; expectedVersion?: number | undefined },
): Promise<BudgetRow> {
  const { project, budget } = await lockBudget(tx, scope, input.budgetId);
  if (budget.status !== 'draft') {
    throw conflict('budget_not_draft', `A ${budget.status} budget cannot be submitted`);
  }
  if (input.expectedVersion !== undefined && input.expectedVersion !== budget.version) {
    throw staleVersion();
  }
  assertProjectOpen(project);
  const lines = await budgetLinesOf(tx, scope, budget.id);
  const facts = ProjectBudgetApprovalFactsSchema.parse({
    amountNpr: budget.totalNprEquiv,
    budgetKind: budget.kind,
    requesterIsFounder: await isFounder(deps.approvals, tx, scope, input.submittedByUserId),
    projectId: project.id,
  });
  const sodUserIds = [
    ...new Set([budget.createdBy, input.submittedByUserId].filter((u): u is string => u !== null)),
  ];
  const label = budget.kind === 'baseline' ? 'baseline' : `revision ${budget.revisionNo}`;
  const request = await deps.approvals.submit(tx, {
    documentType: PROJECT_BUDGET_DOCUMENT_TYPE,
    documentId: budget.id,
    documentNumber: `${project.code} budget ${budget.kind === 'baseline' ? 'B' : `R${budget.revisionNo}`}`,
    title: `Budget ${label} of ${project.code} ${project.name}`,
    snapshot: {
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      kind: budget.kind,
      revisionNo: budget.revisionNo,
      reason: budget.reason,
      currency: budget.currency,
      fxRate: budget.fxRate,
      total: budget.totalAmount,
      totalNpr: budget.totalNprEquiv,
      lines: lines.map(lineSnapshot),
    },
    facts,
    requesterUserId: input.submittedByUserId,
    submittedByUserId: input.submittedByUserId,
    sodUserIds,
  });
  if (request.status === 'blocked') {
    throw unprocessable('no_eligible_approver', 'Nobody may approve this budget');
  }
  const updated = await updateBudget(
    tx,
    scope,
    budget,
    {
      status: 'pending_approval',
      submittedAt: deps.now,
      submittedBy: input.submittedByUserId,
      approvalRequestId: request.requestId,
    },
    deps.now,
  );
  await deps.audit.record(tx, {
    action: 'project_budget.submitted',
    entityType: BUDGET_AUDIT_ENTITY,
    entityId: budget.id,
    before: budgetSnapshot(budget),
    after: budgetSnapshot(updated),
  });
  return updated;
}

/**
 * The effect of a decided `project_budget` request on its version (B4, B5), in the deciding transaction:
 * - approved: the version in force (if any) is superseded by this one FIRST, then this one is approved, so
 *   project_budgets_one_approved_per_project holds at every statement; an approved baseline stamps the project's
 *   baseline_budget_approved_at through the lifecycle service. A version in force that is not older is refused 409
 *   budget_out_of_date (the database only supersedes by a later revision);
 * - returned: back to draft (editable, submitted afresh); rejected: rejected until a line edit reopens it
 *   (replaceBudgetLines).
 * 409 budget_not_pending when the version is not waiting for a decision; 409 project_closed when approving a version
 * of a completed or cancelled project (returned and rejected still apply, so the request is never stuck).
 */
export async function applyBudgetDecision(
  tx: DbTransaction,
  scope: TxScope,
  deps: BudgetWriteDeps & {
    lifecycle: Pick<ProjectsLifecycleService, 'recordBaselineApproved'>;
  },
  budgetId: string,
  outcome: BudgetOutcome,
): Promise<BudgetRow> {
  const { project, budget } = await lockBudget(tx, scope, budgetId);
  if (budget.status !== 'pending_approval') {
    throw conflict(
      'budget_not_pending',
      `The budget is ${budget.status}, not waiting for a decision`,
    );
  }
  // A version pending when its project was completed or cancelled cannot come into force: approving it is refused
  // (and act() rolls the decision back), while returning or rejecting it still closes the request.
  if (outcome === 'approved') assertProjectOpen(project);
  const audit = (action: string, after: BudgetRow, id = budget.id, before = budget) =>
    deps.audit.record(tx, {
      action,
      entityType: BUDGET_AUDIT_ENTITY,
      entityId: id,
      before: budgetSnapshot(before),
      after: budgetSnapshot(after),
    });

  if (outcome === 'returned') {
    const updated = await updateBudget(
      tx,
      scope,
      budget,
      { status: 'draft', submittedAt: null, submittedBy: null, approvalRequestId: null },
      deps.now,
    );
    await audit('project_budget.returned', updated);
    return updated;
  }
  if (outcome === 'rejected') {
    const updated = await updateBudget(
      tx,
      scope,
      budget,
      { status: 'rejected', rejectedAt: deps.now },
      deps.now,
    );
    await audit('project_budget.rejected', updated);
    return updated;
  }

  const inForce = await tx
    .select()
    .from(projectBudgets)
    .where(
      scoped(scope).where(
        projectBudgets,
        and(
          eq(projectBudgets.projectId, project.id),
          eq(projectBudgets.status, 'approved'),
          ne(projectBudgets.id, budget.id),
        ),
      ),
    )
    .for('no key update');
  for (const current of inForce) {
    if (current.revisionNo >= budget.revisionNo) {
      throw conflict(
        'budget_out_of_date',
        `Revision ${current.revisionNo} is already in force; revision ${budget.revisionNo} cannot replace it`,
      );
    }
    // Only the supersede columns change (project_budgets_guard compares the rest of the row).
    const superseded = await updateBudget(
      tx,
      scope,
      current,
      { status: 'superseded', supersededAt: deps.now, supersededByBudgetId: budget.id },
      deps.now,
    );
    await audit('project_budget.superseded', superseded, current.id, current);
  }
  const approved = await updateBudget(
    tx,
    scope,
    budget,
    { status: 'approved', approvedAt: deps.now },
    deps.now,
  );
  await audit('project_budget.approved', approved);
  if (approved.kind === 'baseline') {
    await deps.lifecycle.recordBaselineApproved(tx, scope, { projectId: project.id, at: deps.now });
  }
  return approved;
}

/** The ids of the given project's budget versions in `statuses` (reads for the DTO's variance). */
export function budgetsOfProject(
  tx: DbTransaction,
  scope: TxScope,
  projectId: string,
  statuses?: BudgetRow['status'][],
): Promise<BudgetRow[]> {
  return tx
    .select()
    .from(projectBudgets)
    .where(
      scoped(scope).where(
        projectBudgets,
        and(
          eq(projectBudgets.projectId, projectId),
          statuses === undefined ? undefined : inArray(projectBudgets.status, statuses),
        ),
      ),
    )
    .orderBy(asc(projectBudgets.revisionNo));
}
