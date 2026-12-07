// TimesheetEntriesService: time recorded per person, project and piece of work (US-210), submitted for the two-stage
// approval (US-211, D-P5-11), decided in bulk from the inbox, and rolled up per project (D-P5-07). Serves the NFRs:
// - "a submitted entry is locked": edit and delete are refused (409) unless the entry is a draft or returned; the
//   guard (timesheet_entries_guard) is the backstop, and its refusals map to the same clean answers;
// - "approval stays per entry": each submitted entry gets its own approval request (facts per
//   TimesheetApprovalFactsSchema), and a resubmission after a return gets a fresh one with the line manager's stage
//   cleared;
// - "cost is need-to-know": the frozen cost and billable figures appear only for timesheet.cost.read, the labour
//   cost, billable amount and unpriced billable hours of the rollup only for project.cost.read, its budget only for
//   a project.budget.read that reaches the project, and no individual rate ever appears here;
// - "a decision needs what the inbox needs": a bulk decision on a step that needs a recent sign-in (needsStepUp, K7)
//   asks the caller's proof first, per item, as the approvals controller does;
// - "no lost updates": every write runs in withIdempotency and checks expectedVersion on a locked row.
// Lock order (0224's rule: the parent before the first write to its children or the first audited write): withTx
// takes the tenant audit lock first, then the project rows FOR NO KEY UPDATE in id order, then the entry rows FOR
// UPDATE in id order, then the approval rows and the audited writes. A 40P01 reruns the whole transaction.
import {
  entryHours,
  timesheetEntryEditable,
  type BulkTimesheetDecisionBody,
  type BulkTimesheetDecisionResult,
  type ListTimesheetEntriesQuery,
  type Permission,
  type ProjectLabourRollupDto,
  type TimesheetApprovalFacts,
  type TimesheetEntryDto,
  type TimesheetEntryInput,
} from '@bos/contracts';
import {
  approvalRequests,
  pmWorkItems,
  projectTeamMembers,
  projects,
  scoped,
  timesheetEntries,
  userEntities,
} from '@bos/db';
import {
  HttpException,
  Inject,
  Injectable,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import type { TxScope } from '../../platform/db/tx';
import { TIMESHEET_ENTRY_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import { needsStepUp } from '../approvals/approvals.controller';
import { ApprovalsService } from '../approvals/requests.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { TIMESHEETS_CLOCK, assertGranted, workdayHoursOf } from './cost-rates.service';
import { TimesheetsCaller } from './timesheets.caller';
import {
  LOGGABLE_PROJECT_STATUSES,
  TIMESHEET_ENTRY_AUDIT_ENTITY,
  badRequest,
  conflict,
  forbidden,
  notFound,
  rethrowTimesheetDbError,
  staleVersion,
  toEntryDto,
  type TimesheetEntryRow,
} from './timesheets.rules';
import { withTxRetryingDeadlock } from './timesheets.tx';

type ProjectRow = typeof projects.$inferSelect;
type Decision = BulkTimesheetDecisionBody['decision'];
type DecisionResult = BulkTimesheetDecisionResult['results'][number];
type DecisionOutcome = Omit<DecisionResult, 'approvalRequestId'>;

/**
 * Proves the caller signed in recently (K7), or rejects with StepUpRequiredException (401). The controller binds it
 * to the request's ID token header and access token user; it is asked only for an item whose step needs it.
 */
export type ProveRecentSignIn = () => Promise<void>;

type Currency = NonNullable<ProjectLabourRollupDto['budget']['budgetCurrency']>;

/** One row of the rollup statement. Every figure is text, so no numeric passes through a JS number. */
interface RollupRow extends Record<string, unknown> {
  project_manager_user_id: string;
  approved: string;
  billable: string;
  non_billable: string;
  unpriced_billable: string;
  pending: string;
  currencies: {
    currency: string;
    labourCost: string;
    billableAmount: string;
    unpricedBillableHours: string;
  }[];
  budget_total: string | null;
  budget_currency: string | null;
}

/** The text of an HTTP refusal, for a bulk result item (the contract caps it at 500). */
function refusalMessage(error: HttpException): string {
  const body = error.getResponse();
  const message =
    typeof body === 'object' && 'message' in body && typeof body.message === 'string'
      ? body.message
      : error.message;
  return message.slice(0, 500);
}

const NOTHING: SQL = sql`false`;

/** Staff whose `action` grant reaches the entry of `ownerUserId`, by the scope rules of can(). */
function reaches(p: Principal, action: Permission, scope: TxScope, ownerUserId: string): boolean {
  return (
    p.orgKind === 'staff' &&
    can(p, action, { ...scope, ownerUserId, departmentId: null, sodUserIds: [] }).allowed
  );
}

/**
 * The entries `p` may read: every entry of the entity with timesheet.read at `all`; their own otherwise (and, at
 * `department`, the entries of their department's members too). A portal caller, an inactive user or no grant
 * matches nothing.
 */
export function entryReadWhere(p: Principal, scope: TxScope): SQL {
  if (p.status !== 'active' || p.orgKind !== 'staff') return NOTHING;
  const grant = p.grants.get('timesheet.read');
  const s = scoped(scope);
  switch (grant) {
    case 'all':
      return s.where(timesheetEntries);
    case 'department':
      return s.where(
        timesheetEntries,
        p.departmentId === null
          ? eq(timesheetEntries.userId, p.userId)
          : sql`(${timesheetEntries.userId} = ${p.userId} OR ${timesheetEntries.userId} IN (
              SELECT ${userEntities.userId} FROM ${userEntities}
               WHERE ${userEntities.tenantId} = ${scope.tenantId}
                 AND ${userEntities.organizationId} = ${scope.organizationId}
                 AND ${userEntities.departmentId} = ${p.departmentId}))`,
      );
    case 'own':
      return s.where(timesheetEntries, eq(timesheetEntries.userId, p.userId));
    default:
      return NOTHING;
  }
}

@Injectable()
export class TimesheetEntriesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly caller: TimesheetsCaller,
    private readonly reportingLine: ReportingLineService,
    @Optional()
    @Inject(TIMESHEETS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ------------------------------------------------------------------------------------------- reads

  /** A page of entries, newest work date first. `who: 'all'` needs timesheet.read at `all` (403 otherwise). */
  async list(
    query: ListTimesheetEntriesQuery,
  ): Promise<{ rows: TimesheetEntryDto[]; total: number }> {
    const { scope, principal } = this.caller.current();
    if (query.who === 'all' && principal.grants.get('timesheet.read') !== 'all') {
      throw forbidden('You may read only your own timesheet entries');
    }
    const filters: SQL[] = [
      entryReadWhere(principal, scope),
      ...(query.who === 'own' ? [eq(timesheetEntries.userId, principal.userId)] : []),
      ...(query.projectId === undefined ? [] : [eq(timesheetEntries.projectId, query.projectId)]),
      ...(query.userId === undefined ? [] : [eq(timesheetEntries.userId, query.userId)]),
      ...(query.status === undefined || query.status.length === 0
        ? []
        : [inArray(timesheetEntries.status, query.status)]),
      ...(query.from === undefined ? [] : [gte(timesheetEntries.workDate, query.from)]),
      ...(query.to === undefined ? [] : [lte(timesheetEntries.workDate, query.to)]),
    ];
    const where = and(...filters);
    const [rows, total] = await Promise.all([
      this.db
        .select()
        .from(timesheetEntries)
        .where(where)
        .orderBy(desc(timesheetEntries.workDate), desc(timesheetEntries.createdAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.$count(timesheetEntries, where),
    ]);
    const withCost = this.mayReadCost(principal);
    return { rows: rows.map((r) => toEntryDto(r, withCost)), total };
  }

  /** One entry; 404 outside the caller's read scope. */
  async get(id: string): Promise<TimesheetEntryDto> {
    const { scope, principal } = this.caller.current();
    const [row] = await this.db
      .select()
      .from(timesheetEntries)
      .where(and(entryReadWhere(principal, scope), eq(timesheetEntries.id, id)))
      .limit(1);
    if (row === undefined) throw notFound('Timesheet entry');
    return toEntryDto(row, this.mayReadCost(principal));
  }

  // ------------------------------------------------------------------------------------------- writes

  /** A draft entry of the caller's own time. */
  async create(body: TimesheetEntryInput, idempotencyKey: string): Promise<TimesheetEntryDto> {
    const { scope, actor, principal } = this.caller.current();
    assertGranted(principal, 'timesheet.write');
    return this.write(
      scope,
      actor,
      'timesheets.entry.create',
      idempotencyKey,
      body,
      201,
      async (tx) => {
        const project = (await this.lockProjects(tx, scope, [body.projectId])).get(body.projectId);
        await this.assertMayLog(tx, scope, project, principal.userId, body.workItemId ?? null);
        const workday = await workdayHoursOf(tx, scope);
        const now = this.clock();
        const [row] = await tx
          .insert(timesheetEntries)
          .values({
            ...scope,
            ...this.contentOf(body, workday),
            userId: principal.userId,
            status: 'draft',
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        await this.audit.record(tx, {
          action: 'timesheets.entry.created',
          entityType: TIMESHEET_ENTRY_AUDIT_ENTITY,
          entityId: row!.id,
          after: { status: 'draft', projectId: body.projectId, hours: row!.hours },
        });
        return toEntryDto(row!, this.mayReadCost(principal));
      },
    );
  }

  /** Replaces the content of a draft or returned entry. 404 outside scope, 409 when locked or stale. */
  async update(
    id: string,
    expectedVersion: number,
    body: TimesheetEntryInput,
    idempotencyKey: string,
  ): Promise<TimesheetEntryDto> {
    const { scope, actor, principal } = this.caller.current();
    assertGranted(principal, 'timesheet.write');
    return this.write(
      scope,
      actor,
      'timesheets.entry.update',
      idempotencyKey,
      { id, expectedVersion, body },
      200,
      async (tx) => {
        const current = await this.peek(tx, scope, id);
        const locked = await this.lockProjects(tx, scope, [current.projectId, body.projectId]);
        const entry = await this.lockEditable(
          tx,
          scope,
          principal,
          'timesheet.write',
          id,
          expectedVersion,
        );
        if (entry.projectId !== current.projectId) throw staleVersion();
        await this.assertMayLog(
          tx,
          scope,
          locked.get(body.projectId),
          entry.userId,
          body.workItemId ?? null,
        );
        const workday = await workdayHoursOf(tx, scope);
        const row = await updateVersioned(tx, timesheetEntries, id, entry.version, {
          ...this.contentOf(body, workday),
          updatedAt: this.clock(),
        });
        await this.audit.record(tx, {
          action: 'timesheets.entry.updated',
          entityType: TIMESHEET_ENTRY_AUDIT_ENTITY,
          entityId: id,
          before: { projectId: entry.projectId, hours: entry.hours },
          after: { projectId: row.projectId, hours: row.hours },
        });
        return toEntryDto(row, this.mayReadCost(principal));
      },
    );
  }

  /** Deletes a draft or returned entry. 404 outside scope, 409 when locked or stale. */
  async remove(
    id: string,
    expectedVersion: number | undefined,
    idempotencyKey: string,
  ): Promise<void> {
    const { scope, actor, principal } = this.caller.current();
    assertGranted(principal, 'timesheet.write');
    await this.write(
      scope,
      actor,
      'timesheets.entry.delete',
      idempotencyKey,
      { id, expectedVersion },
      204,
      async (tx) => {
        const current = await this.peek(tx, scope, id);
        await this.lockProjects(tx, scope, [current.projectId]);
        const entry = await this.lockEditable(
          tx,
          scope,
          principal,
          'timesheet.write',
          id,
          expectedVersion,
        );
        await tx.delete(timesheetEntries).where(eq(timesheetEntries.id, entry.id));
        await this.audit.record(tx, {
          action: 'timesheets.entry.deleted',
          entityType: TIMESHEET_ENTRY_AUDIT_ENTITY,
          entityId: id,
          before: { status: entry.status, projectId: entry.projectId, hours: entry.hours },
        });
        return null;
      },
    );
  }

  /**
   * Submits draft or returned entries, all or none, each with its own approval request. 404 for an entry outside
   * scope, 409 when one is locked, stale or on a project no longer open for time, 422 NO_ELIGIBLE_APPROVER when an
   * entry's route has nobody who may decide a step (nothing is submitted then).
   */
  async submit(
    items: readonly { id: string; expectedVersion: number }[],
    idempotencyKey: string,
  ): Promise<TimesheetEntryDto[]> {
    const { scope, actor, principal } = this.caller.current();
    assertGranted(principal, 'timesheet.submit');
    return this.write(
      scope,
      actor,
      'timesheets.entry.submit',
      idempotencyKey,
      { items },
      200,
      async (tx) => {
        const ids = [...new Set(items.map((i) => i.id))].sort();
        if (ids.length !== items.length) throw badRequest('Each entry appears once');
        const peeked = await tx
          .select({ id: timesheetEntries.id, projectId: timesheetEntries.projectId })
          .from(timesheetEntries)
          .where(scoped(scope).where(timesheetEntries, inArray(timesheetEntries.id, ids)));
        if (peeked.length !== ids.length) throw notFound('Timesheet entry');
        const locked = await this.lockProjects(
          tx,
          scope,
          peeked.map((p) => p.projectId),
        );
        const now = this.clock();
        const out: TimesheetEntryDto[] = [];
        for (const id of ids) {
          const expected = items.find((i) => i.id === id)!.expectedVersion;
          const entry = await this.lockEditable(
            tx,
            scope,
            principal,
            'timesheet.submit',
            id,
            expected,
          );
          const project = locked.get(entry.projectId);
          if (project === undefined) throw staleVersion();
          if (!LOGGABLE_PROJECT_STATUSES.has(project.status)) {
            throw conflict(`Time cannot be submitted on a ${project.status} project`);
          }
          // Still on the team (or the PM), and the work item still the project's: under the project lock taken
          // above, so a removal from the team either commits first and is seen here, or waits for this submit.
          await this.assertMayLog(tx, scope, project, entry.userId, entry.workItemId);
          out.push(await this.submitOne(tx, scope, principal, entry, project, now));
        }
        return out;
      },
    );
  }

  private async submitOne(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    entry: TimesheetEntryRow,
    project: ProjectRow,
    now: Date,
  ): Promise<TimesheetEntryDto> {
    const [membership] = await tx
      .select({ departmentId: userEntities.departmentId })
      .from(userEntities)
      .where(scoped(scope).where(userEntities, eq(userEntities.userId, entry.userId)))
      .limit(1);
    // The line manager on the day the work was done: the functional manager with a login, else the department head.
    const line = await this.reportingLine.lineManagerForUser(
      tx,
      scope,
      entry.userId,
      entry.workDate,
    );
    const facts: TimesheetApprovalFacts = {
      departmentId: membership?.departmentId ?? null,
      lineManagerUserId: line.userId,
      projectManagerUserId: project.projectManagerUserId,
      projectId: project.id,
      hours: entry.hours,
      billable: entry.billable,
    };
    const request = await this.approvals.submit(tx, {
      documentType: TIMESHEET_ENTRY_DOCUMENT_TYPE,
      documentId: entry.id,
      title: `Timesheet: ${entry.hours} h on ${project.code}, ${entry.workDate}`,
      snapshot: {
        timesheetEntry: {
          id: entry.id,
          userId: entry.userId,
          projectId: project.id,
          projectCode: project.code,
          workItemId: entry.workItemId,
          workDate: entry.workDate,
          unit: entry.unit,
          quantity: entry.quantity,
          workdayHours: entry.workdayHours,
          hours: entry.hours,
          billable: entry.billable,
          description: entry.description,
        },
      },
      facts,
      requesterUserId: entry.userId,
      submittedByUserId: principal.userId,
      // Nobody approves their own time, nor time they pressed submit on.
      sodUserIds: [...new Set([entry.userId, principal.userId])],
    });
    if (request.status === 'blocked') {
      throw new UnprocessableEntityException({
        code: 'NO_ELIGIBLE_APPROVER',
        message:
          'This timesheet entry cannot be submitted: a stage of its approval has nobody who may decide it',
      });
    }
    const row = await updateVersioned(tx, timesheetEntries, entry.id, entry.version, {
      status: 'submitted',
      submittedAt: now,
      approvalRequestId: request.requestId,
      // A resubmission after a return starts both stages again.
      lineManagerApprovedAt: null,
      lineManagerApprovedBy: null,
      decisionReason: null,
      updatedAt: now,
    });
    await this.audit.record(tx, {
      action: 'timesheets.entry.submitted',
      entityType: TIMESHEET_ENTRY_AUDIT_ENTITY,
      entityId: entry.id,
      before: { status: entry.status },
      after: { status: 'submitted', approvalRequestId: request.requestId },
    });
    return toEntryDto(row, this.mayReadCost(principal));
  }

  // ------------------------------------------------------------------------------------------- decisions

  /**
   * Decides many entries' approval requests, each through ApprovalsService.act with its full checks (separation of
   * duties included) in a transaction of its own, so one refusal never undoes or blocks another. Not inside a
   * transaction here: act opens its own. The Idempotency-Key of each act is derived from the request, the version
   * and the decision, so a retried bulk click replays instead of deciding twice.
   * An error that is not a 4xx refusal (a lost connection, a busy database, a bug) aborts the rest of the batch and reaches the
   * caller: the items already decided stay decided, and resending the same batch is the recovery, since each
   * decided item replays as `done` through its derived key.
   * An item whose step needs a recent sign-in (needsStepUp, the inbox route's rule) asks `proveRecentSignIn` first;
   * without the proof it is `refused` with the reason and nothing is decided.
   */
  async decide(
    body: BulkTimesheetDecisionBody,
    proveRecentSignIn: ProveRecentSignIn,
  ): Promise<BulkTimesheetDecisionResult> {
    const { scope, principal } = this.caller.current();
    if (principal.orgKind !== 'staff') throw forbidden('You may not do this');
    const comment = body.comment?.trim();
    const results: DecisionResult[] = [];
    for (const item of body.items) {
      results.push({
        approvalRequestId: item.approvalRequestId,
        ...(await this.decideOne(scope, body.decision, comment, item, proveRecentSignIn)),
      });
    }
    return { results };
  }

  /**
   * One item's outcome. `not_found`: no timesheet request with that id in the caller's entity. `not_permitted`:
   * the request is there but the engine refuses this caller (not an approver of the active step, separation of
   * duties); the existence check is scoped to the entity, so this tells nothing across entities. `stale`: the
   * request moved on (another version or no longer pending). `refused`: the request is as the caller saw it but
   * the decision broke a business rule (no cost rate in force, a reason missing) or the step needs a recent sign-in
   * the caller has not proven, with the reason in `message`.
   */
  private async decideOne(
    scope: TxScope,
    decision: Decision,
    comment: string | undefined,
    item: { approvalRequestId: string; expectedVersion: number },
    proveRecentSignIn: ProveRecentSignIn,
  ): Promise<DecisionOutcome> {
    // Only a timesheet request: this endpoint must not become a generic act route for every document type.
    const requestNow = () =>
      this.db
        .select({ version: approvalRequests.version, status: approvalRequests.status })
        .from(approvalRequests)
        .where(
          scoped(scope).where(
            approvalRequests,
            and(
              eq(approvalRequests.id, item.approvalRequestId),
              eq(approvalRequests.documentType, TIMESHEET_ENTRY_DOCUMENT_TYPE),
            ),
          ),
        )
        .limit(1);
    const [request] = await requestNow();
    if (request === undefined) return { outcome: 'not_found' };
    const action = {
      action: decision,
      expectedVersion: item.expectedVersion,
      ...(comment === undefined || comment === '' ? {} : { comment }),
    };
    const key = `timesheet-decision:${item.approvalRequestId}:${item.expectedVersion}:${decision}`;
    try {
      // As ApprovalsController.decide: the active assignment (or an exact replay) first, then the step-up rule.
      const visible = await this.approvals.getForAction(item.approvalRequestId, action, key);
      if (needsStepUp(visible, item.expectedVersion)) await proveRecentSignIn();
      await this.approvals.act(item.approvalRequestId, action, key);
      return { outcome: 'done' };
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) throw error;
      const status = error.getStatus();
      // The engine answers 404 to a caller who may not see the request (a PM before stage 2) and 403 to one it
      // shows but refuses; the request was found above, so both are a refusal of this caller.
      if (status === 404 || status === 403) return { outcome: 'not_permitted' };
      if (status === 409) {
        // act rolled back, so the row is as it was: a 409 with the request unchanged came from a rule, not a race.
        const [after] = await requestNow();
        if (
          after === undefined ||
          after.version !== item.expectedVersion ||
          after.status !== 'pending'
        ) {
          return { outcome: 'stale' };
        }
      }
      return { outcome: 'refused', message: refusalMessage(error) };
    }
  }

  // ------------------------------------------------------------------------------------------- rollup

  /**
   * The project's hours by approval state; for project.cost.read also the frozen labour cost and billable amount
   * per currency and the unpriced billable hours; for a project.budget.read that reaches the project the approved
   * budget total. The project's Project Manager without project.cost.read gets hours (and the budget if their grant
   * reaches it), but not the unpriced hours: those tell whose rate card has no billable rate. Anyone else 403 (404 for
   * a project outside the entity). No rate is ever returned. One statement, so every figure is from one snapshot:
   * an approval committing meanwhile is in all of them or in none.
   */
  async rollup(projectId: string): Promise<ProjectLabourRollupDto> {
    const { scope, principal } = this.caller.current();
    if (principal.orgKind !== 'staff' || principal.status !== 'active') {
      throw forbidden('You may not do this');
    }
    const { rows } = await this.db.execute<RollupRow>(sql`
      WITH project AS (
        SELECT id, project_manager_user_id FROM app.projects
         WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND id = ${projectId}
      ), entry AS (
        SELECT e.* FROM app.timesheet_entries e JOIN project p ON p.id = e.project_id
         WHERE e.tenant_id = ${scope.tenantId} AND e.organization_id = ${scope.organizationId}
      ), by_currency AS (
        SELECT cost_currency,
               sum(computed_cost)::numeric(18, 2)::text AS labour_cost,
               coalesce(sum(computed_billable_amount) FILTER (WHERE billable), 0)::numeric(18, 2)::text
                 AS billable_amount,
               coalesce(sum(hours) FILTER (WHERE billable AND frozen_billable_rate IS NULL), 0)::numeric(18, 2)::text
                 AS unpriced_billable_hours
          FROM entry WHERE status = 'approved' AND cost_currency IS NOT NULL
         GROUP BY cost_currency
      )
      SELECT p.project_manager_user_id,
             coalesce(sum(e.hours) FILTER (WHERE e.status = 'approved'), 0)::numeric(18, 2)::text AS approved,
             coalesce(sum(e.hours) FILTER (WHERE e.status = 'approved' AND e.billable), 0)::numeric(18, 2)::text
               AS billable,
             coalesce(sum(e.hours) FILTER (WHERE e.status = 'approved' AND NOT e.billable), 0)::numeric(18, 2)::text
               AS non_billable,
             coalesce(sum(e.hours) FILTER (
               WHERE e.status = 'approved' AND e.billable AND e.frozen_billable_rate IS NULL
             ), 0)::numeric(18, 2)::text AS unpriced_billable,
             coalesce(sum(e.hours) FILTER (WHERE e.status IN ('submitted', 'line_manager_approved')), 0)
               ::numeric(18, 2)::text AS pending,
             (SELECT coalesce(json_agg(json_build_object(
                       'currency', c.cost_currency, 'labourCost', c.labour_cost,
                       'billableAmount', c.billable_amount, 'unpricedBillableHours', c.unpriced_billable_hours
                     ) ORDER BY c.cost_currency), '[]'::json)
                FROM by_currency c) AS currencies,
             -- The budget in force: at most one approved version per project (project_budgets_one_approved_per_project).
             b.total_amount::text AS budget_total,
             b.currency AS budget_currency
        FROM project p
        LEFT JOIN entry e ON true
        LEFT JOIN app.project_budgets b
          ON b.tenant_id = ${scope.tenantId} AND b.organization_id = ${scope.organizationId}
         AND b.project_id = p.id AND b.status = 'approved'
       GROUP BY p.project_manager_user_id, b.total_amount, b.currency`);
    const row = rows[0];
    if (row === undefined) throw notFound('Project');
    const costRead = can(principal, 'project.cost.read').allowed;
    if (!costRead && row.project_manager_user_id !== principal.userId) {
      throw forbidden('Only the Project Manager and cost readers see the labour rollup');
    }
    // project.budget.read is record scoped: `own` reaches a project the caller manages.
    const budgetRead = can(principal, 'project.budget.read', {
      ...scope,
      ownerUserId: row.project_manager_user_id,
      departmentId: null,
      sodUserIds: [],
    }).allowed;
    return {
      projectId,
      approvedHours: row.approved,
      billableHours: row.billable,
      nonBillableHours: row.non_billable,
      pendingHours: row.pending,
      ...(costRead
        ? {
            unpricedBillableHours: row.unpriced_billable,
            currencies: row.currencies.map((c) => ({
              ...c,
              currency: c.currency as Currency,
            })),
          }
        : {}),
      budget: !budgetRead
        ? {}
        : row.budget_total === null
          ? { budgetTotal: null }
          : {
              budgetTotal: row.budget_total,
              budgetCurrency: row.budget_currency as Currency,
            },
    };
  }

  // ------------------------------------------------------------------------------------------- helpers

  private mayReadCost(p: Principal): boolean {
    return p.orgKind === 'staff' && can(p, 'timesheet.cost.read').allowed;
  }

  /** One idempotent write transaction, rerun on a deadlock, with the guard's refusals mapped to clean answers. */
  private async write<T>(
    scope: TxScope,
    actor: ReturnType<TimesheetsCaller['current']>['actor'],
    command: string,
    key: string,
    body: unknown,
    status: number,
    fn: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await withTxRetryingDeadlock(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(tx, { command, key, body }, async () => ({
          status,
          response: await fn(tx),
        }));
        return done.response;
      });
    } catch (error) {
      rethrowTimesheetDbError(error);
    }
  }

  private contentOf(body: TimesheetEntryInput, workday: string) {
    return {
      projectId: body.projectId,
      workItemId: body.workItemId ?? null,
      workDate: body.workDate,
      unit: body.unit,
      quantity: body.quantity,
      workdayHours: workday,
      hours: entryHours(body.unit, body.quantity, workday),
      billable: body.billable,
      description: body.description,
    };
  }

  /** The projects, locked FOR NO KEY UPDATE in id order (the parent lock of 0224's lock-order rule). */
  private async lockProjects(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<Map<string, ProjectRow>> {
    const map = new Map<string, ProjectRow>();
    for (const id of [...new Set(ids)].sort()) {
      const [row] = await tx
        .select()
        .from(projects)
        .where(scoped(scope).where(projects, eq(projects.id, id)))
        .for('no key update');
      if (row !== undefined) map.set(id, row);
    }
    return map;
  }

  /**
   * Time may be logged on the project by `userId`: the project is of this entity and open for time, the person is
   * on its team (a project_team_members row) or is its Project Manager, and the work item, if any, is the project's.
   */
  private async assertMayLog(
    tx: DbTransaction,
    scope: TxScope,
    project: ProjectRow | undefined,
    userId: string,
    workItemId: string | null,
  ): Promise<void> {
    if (project === undefined) throw badRequest('Unknown project');
    if (!LOGGABLE_PROJECT_STATUSES.has(project.status)) {
      throw conflict(`Time cannot be logged on a ${project.status} project`);
    }
    if (project.projectManagerUserId !== userId) {
      const [member] = await tx
        .select({ id: projectTeamMembers.id })
        .from(projectTeamMembers)
        .where(
          scoped(scope).where(
            projectTeamMembers,
            and(
              eq(projectTeamMembers.projectId, project.id),
              eq(projectTeamMembers.userId, userId),
            ),
          ),
        )
        .limit(1);
      if (member === undefined) throw forbidden('Only the project team logs time on this project');
    }
    if (workItemId !== null) {
      const [item] = await tx
        .select({ id: pmWorkItems.id })
        .from(pmWorkItems)
        .where(
          scoped(scope).where(
            pmWorkItems,
            and(eq(pmWorkItems.id, workItemId), eq(pmWorkItems.projectId, project.id)),
          ),
        )
        .limit(1);
      if (item === undefined) throw badRequest('The work item is not one of this project');
    }
  }

  /** The entry's project, read before the locks (the project is locked first); 404 outside the entity. */
  private async peek(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<{ projectId: string }> {
    const [row] = await tx
      .select({ projectId: timesheetEntries.projectId })
      .from(timesheetEntries)
      .where(scoped(scope).where(timesheetEntries, eq(timesheetEntries.id, id)));
    if (row === undefined) throw notFound('Timesheet entry');
    return row;
  }

  /**
   * The entry, locked, when `action` reaches it (404 otherwise: a 403 would confirm a guessed id), at
   * `expectedVersion` (409) and a draft or returned (409; the guard's timesheet_entries_locked_check is the backstop).
   */
  private async lockEditable(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    action: Permission,
    id: string,
    expectedVersion: number | undefined,
  ): Promise<TimesheetEntryRow> {
    const [entry] = await tx
      .select()
      .from(timesheetEntries)
      .where(scoped(scope).where(timesheetEntries, eq(timesheetEntries.id, id)))
      .for('update');
    if (entry === undefined || !reaches(principal, action, scope, entry.userId)) {
      throw notFound('Timesheet entry');
    }
    if (expectedVersion !== undefined && entry.version !== expectedVersion) throw staleVersion();
    if (!timesheetEntryEditable(entry.status)) {
      throw conflict(
        `A ${entry.status} timesheet entry is locked; only a draft or returned entry can be changed`,
      );
    }
    return entry;
  }
}
