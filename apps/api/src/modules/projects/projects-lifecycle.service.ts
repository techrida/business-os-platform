// ProjectsLifecycleService (P5-U3, US-206/207/216, D-P5-01/02/10/15): THE ONLY writer of a project's lifecycle
// columns: status, planned_start/planned_end, plan_version, baseline_budget_approved_at, held_at/hold_reason,
// completed_at, cancelled_*, project_manager_user_id, and the state of its closure checklist rows. Other modules
// never update app.projects; they call the in-tx methods below.
// Serves the NFRs:
// - "every change is audited": each write records before/after (and the reason) in the same transaction;
// - "lock order" (P7): every transaction locks the project FOR NO KEY UPDATE first (lockProject) and runs with the
//   lazy audit lock; the HTTP methods retry the whole transaction on a deadlock (withProjectTx);
// - "the database is the backstop": the API pre-checks with clear codes, and the projects_guard / checklist
//   triggers refuse the same moves, mapped to the same codes (pg-errors.ts);
// - "deny by default": every read is scoped to the caller's entity; a project the caller cannot read is a 404.
// X2: while a project_cancellation request of the project is pending (or blocked), every other status move is
// refused 409 cancellation_pending, so an approval cannot land on a project that moved on meanwhile.
import {
  CLOSURE_CHECKLIST_ITEMS,
  DEFAULT_PM_STATES,
  canMoveProject,
  closureComplete,
  WorkflowSpecSchema,
  type ClosureChecklistEntry,
  type ClosureChecklistItem,
  type CreateManualProjectBody,
  type Permission,
  type ListProjectsQuery,
  type ProjectBusinessCategory,
  type ProjectBudgetDraft,
  type ProjectDto,
  type ProjectSortKey,
  type ProjectStatus,
  type ProjectTeamMember,
  type RequestProjectCancellationBody,
  type UpdateProjectPlanBody,
} from '@bos/contracts';
import {
  approvalRequests,
  parties,
  partyContacts,
  partyRoles,
  pmStates,
  pmWorkItemAssignees,
  projectClosureChecklists,
  projectTeamMembers,
  projects,
  salesOrders,
  scoped,
  uatWaivers,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { type Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { exactMatch, sortOrder, type SortColumns } from '../../platform/list';
import { NotifyService } from '../../platform/notify/notify.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import {
  PROJECT_CANCELLATION_DOCUMENT_TYPE,
  UAT_WAIVER_DOCUMENT_TYPE,
} from '../access-settings/access-catalogue';
import { ApprovalsService } from '../approvals/requests.service';
import { createBudgetDraft, submitBudgetForApproval } from './budget-writes';
import { lockProject, projectNotFound, withProjectTx, type ProjectRow } from './project-lock';
import { ProjectsCaller } from './projects.caller';

/** Injection token for a test clock; production falls back to the system time. */
export const PROJECTS_CLOCK = Symbol('PROJECTS_CLOCK');

/** The numbering series of projects: PRJ-2083/84-00001. */
export const PROJECT_SERIES = 'PRJ';
/** The team role of the project's manager (H8). */
export const PROJECT_MANAGER_TEAM_ROLE = 'Project Manager';
const AUDIT_ENTITY = 'projects';
const PROJECT_SORT_COLUMNS = {
  code: projects.code,
  name: projects.name,
  status: projects.status,
  type: projects.type,
  customer: sql<
    string | null
  >`(select ${parties.legalName} from ${parties} where ${parties.tenantId} = ${projects.tenantId} and ${parties.id} = ${projects.customerPartyId})`,
  plannedStart: projects.plannedStart,
  plannedEnd: projects.plannedEnd,
  contractValue: projects.contractValue,
  created: projects.createdAt,
  updated: projects.updatedAt,
} satisfies SortColumns<ProjectSortKey>;
/** The statuses a project_cancellation request may be opened from, and its approval may cancel. */
const CANCELLABLE: readonly ProjectStatus[] = [
  'draft',
  'planned',
  'active',
  'on_hold',
  'awaiting_customer',
];
/** The statuses whose plan updatePlan may edit; after activation only an approved change request moves the plan. */
const PLAN_EDITABLE: readonly ProjectStatus[] = ['draft', 'planned'];

const conflict = (code: string, message: string) => new ConflictException({ code, message });
const unprocessable = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });
const forbidden = (reason: string) =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });
const notProjectManager = () =>
  new ForbiddenException({
    code: 'not_project_manager',
    message: "Only the project's Project Manager can do this",
    reason: 'not_project_manager',
  });
const staleVersion = () =>
  new ConflictException('This record was changed by someone else; reload it and try again');

/** created_by and the like are uuid FKs to app.users; a system or seed actor is recorded as NULL. */
const userIdOf = (actor: Actor): string | null => (actor.kind === 'user' ? actor.id : null);

/** Staff only: the project routes carry internal figures; the customer reads through the portal. */
function assertStaff(p: Principal): void {
  if (p.orgKind !== 'staff') throw forbidden('no_permission');
}

/** Route-level check: the grant alone. */
function assertGrant(p: Principal, action: Permission): void {
  const d = can(p, action);
  if (!d.allowed) throw forbidden(d.reason);
}

/** The project as a record: its manager is the `own` owner. */
const refOf = (row: ProjectRow) => ({
  tenantId: row.tenantId,
  organizationId: row.organizationId,
  ownerUserId: row.projectManagerUserId,
});

/**
 * Reach for project.read only, shared by list and detail. Department includes own reach; projects
 * have historically supplied no department to the record check, so it does not add other projects.
 * Budget and write checks continue to use the manager-only ref.
 */
export function projectReadWhere(p: Principal, scope: TxScope): SQL | undefined {
  if (p.tenantId !== scope.tenantId || p.organizationId !== scope.organizationId) {
    return sql`false`;
  }
  const grant = p.grants.get('project.read');
  if (grant === 'all') return undefined;
  if (grant !== 'own' && grant !== 'department') return sql`false`;
  return or(
    eq(projects.projectManagerUserId, p.userId),
    sql`exists (
      select 1 from ${projectTeamMembers}
      where ${projectTeamMembers.tenantId} = ${projects.tenantId}
        and ${projectTeamMembers.organizationId} = ${projects.organizationId}
        and ${projectTeamMembers.projectId} = ${projects.id}
        and ${projectTeamMembers.userId} = ${p.userId}
    )`,
  );
}

/** A project the caller cannot read is a 404; one they read but may not change is a 403. */
function assertOnProject(p: Principal, action: Permission, row: ProjectRow): void {
  if (!can(p, 'project.read', refOf(row)).allowed) throw projectNotFound();
  const d = can(p, action, refOf(row));
  if (!d.allowed) throw forbidden(d.reason);
}

/** What an audit row keeps of the project: the lifecycle columns this service owns. */
function snapshot(row: ProjectRow): Record<string, unknown> {
  return {
    status: row.status,
    plannedStart: row.plannedStart,
    plannedEnd: row.plannedEnd,
    planVersion: row.planVersion,
    baselineBudgetApprovedAt: row.baselineBudgetApprovedAt,
    heldAt: row.heldAt,
    holdReason: row.holdReason,
    completedAt: row.completedAt,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    cancelApprovalRequestId: row.cancelApprovalRequestId,
    projectManagerUserId: row.projectManagerUserId,
    version: row.version,
  };
}

/** A column the database never leaves null (a CHECK holds it) but Drizzle types as nullable. */
function present<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`project ${what} is null`);
  return value;
}

type ProjectSet = Partial<typeof projects.$inferInsert>;

/** The audit action that records an approved change request's plan and budget revision (and its result). */
const PLAN_REVISED = 'project.plan_revised';
/** audit.read_events answers at most this many events per call. */
const AUDIT_PAGE = 500;

/** A 'YYYY-MM-DD' date moved by whole days (calendar arithmetic in UTC, so no daylight-saving drift). */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The input of applyApprovedCrPlanAndBudgetRevision (U6's change-request approval). */
export interface CrPlanAndBudgetRevisionInput {
  projectId: string;
  changeRequestId: string;
  /** Why the plan changes (kept in the audit rows and as the budget revision's reason). */
  reason: string;
  /** Who submits the budget revision for approval (requester, and in separation of duties). */
  submittedByUserId: string;
  /** Moves planned_end by this many days (negative: earlier). Ignored while the project has no planned end. */
  plannedEndDeltaDays?: number | undefined;
  /** The revised budget: made as the next revision draft and submitted for Management approval (X6). */
  budget?: ProjectBudgetDraft | undefined;
}

/** What applyApprovedCrPlanAndBudgetRevision did; a repeat for the same change request answers the first result. */
export interface CrPlanAndBudgetRevisionResult {
  planVersion: number;
  plannedEnd: string | null;
  budgetId: string | null;
  approvalRequestId: string | null;
}

/** One status move of the HTTP surface. */
interface MoveSpec {
  /** The statuses this verb moves from (resume is only from on_hold, even though awaiting_customer -> active exists). */
  from: readonly ProjectStatus[];
  to: ProjectStatus;
  permission: Permission;
  /** Only the project's PM may make the move (403 not_project_manager). */
  pmOnly?: boolean;
  action: string;
  reason?: string;
  set?: (now: Date) => ProjectSet;
}

/** The input of createProjectRows: a Draft project from an accepted handover or the manual fallback (D-P5-01). */
export interface CreateProjectRowsInput {
  name: string;
  type: (typeof projects.$inferInsert)['type'];
  businessCategory?: ProjectBusinessCategory | null;
  origin: 'handover' | 'manual';
  customerPartyId: string | null;
  customerContactId?: string | null;
  salesOrderId?: string | null;
  quotationId?: string | null;
  handoverId?: string | null;
  /** The signed contract of the order (C17). */
  contractId?: string | null;
  /** Required (non-blank) when origin is manual; null for a handover project. */
  manualReason?: string | null;
  projectManagerUserId: string;
  departmentId?: string | null;
  scope?: string;
  currency?: (typeof projects.$inferInsert)['currency'];
  fxRate?: string;
  contractValue?: string;
  contractValueNpr?: string;
}

@Injectable()
export class ProjectsLifecycleService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly caller: ProjectsCaller,
    @Optional() @Inject(NotifyService) private readonly notify: NotifyService | undefined,
    @Optional()
    @Inject(PROJECTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
    // Optional and last: only requestCancellation and applyApprovedCrPlanAndBudgetRevision (when it is given a
    // budget) need the engine, and positional constructions keep compiling.
    @Optional() private readonly approvals?: ApprovalsService,
  ) {}

  // ------------------------------------------------------------------------------------------- HTTP-facing

  /** Draft -> Planned. */
  markPlanned(projectId: string, body: { expectedVersion: number }): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['draft'],
      to: 'planned',
      permission: 'project.write',
      action: 'project.planned',
    });
  }

  /**
   * Plans a Draft or Planned project (US-207): name, scope, planned dates and team. An omitted field is left as it is;
   * a null date clears it. Same rule as markPlanned: staff holding `project.write` on the project (its PM, PMO).
   * Once the project is Active (or any later status) the plan changes only through an approved change request
   * (applyApprovedCrPlanAndBudgetRevision), so every other status is 409 invalid_transition. The dates are checked
   * after merging with the stored ones: an end before the start is 422 invalid_plan_dates (projects_planned_dates_check
   * is the backstop). A given team is the whole team: it must keep the Project Manager (422
   * team_missing_project_manager), every member must be an active staff member of this entity (422
   * invalid_team_member), and a member with assigned work items cannot be removed (409 team_member_assigned).
   * Team user ids are lower-cased first, so a stored member named in another case is the same member, and a person
   * named twice in any case is 422 duplicate_team_member (the contract's check compares the raw strings).
   * Audited as project.plan_updated with the plan before and after.
   */
  async updatePlan(projectId: string, body: UpdateProjectPlanBody): Promise<ProjectDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.write');
    const team = body.team?.map((m) => ({ ...m, userId: m.userId.toLowerCase() }));
    if (team !== undefined && new Set(team.map((m) => m.userId)).size !== team.length) {
      throw unprocessable('duplicate_team_member', 'A person is on the team once');
    }
    const now = this.clock();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await lockProject(tx, scope, projectId);
      assertOnProject(p, 'project.write', row);
      if (row.version !== body.expectedVersion) throw staleVersion();
      if (
        body.type !== undefined &&
        body.type !== row.type &&
        !PLAN_EDITABLE.includes(row.status)
      ) {
        throw conflict(
          'project_type_locked',
          'The project type changes only while the project is Draft or Planned',
        );
      }
      if (!PLAN_EDITABLE.includes(row.status)) {
        throw conflict(
          'invalid_transition',
          `The plan of a ${row.status} project changes only through an approved change request`,
        );
      }
      const plannedStart = body.plannedStart === undefined ? row.plannedStart : body.plannedStart;
      const plannedEnd = body.plannedEnd === undefined ? row.plannedEnd : body.plannedEnd;
      if (plannedStart !== null && plannedEnd !== null && plannedEnd < plannedStart) {
        throw unprocessable(
          'invalid_plan_dates',
          'The planned end cannot be before the planned start',
        );
      }
      const teamBefore = await this.teamOf(tx, scope, row.id);
      if (team !== undefined) {
        await this.replaceTeam(tx, scope, row, teamBefore, team, now);
      }
      const updated = await updateVersioned(tx, projects, row.id, row.version, {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.scope === undefined ? {} : { scope: body.scope }),
        ...(body.type === undefined ? {} : { type: body.type }),
        ...(body.businessCategory === undefined ? {} : { businessCategory: body.businessCategory }),
        plannedStart,
        plannedEnd,
        updatedAt: now,
      });
      const plan = (r: ProjectRow, team: ProjectTeamMember[]) => ({
        name: r.name,
        scope: r.scope,
        plannedStart: r.plannedStart,
        plannedEnd: r.plannedEnd,
        team,
        version: r.version,
      });
      await this.audit.record(tx, {
        action: 'project.plan_updated',
        entityType: AUDIT_ENTITY,
        entityId: row.id,
        before: plan(row, teamBefore),
        after: plan(
          updated,
          team === undefined ? teamBefore : await this.teamOf(tx, scope, row.id),
        ),
      });
      if (updated.type !== row.type) {
        await this.audit.record(tx, {
          action: 'project.type_changed',
          entityType: AUDIT_ENTITY,
          entityId: row.id,
          before: { type: row.type },
          after: { type: updated.type },
        });
      }
      if (updated.businessCategory !== row.businessCategory) {
        await this.audit.record(tx, {
          action: 'project.category_changed',
          entityType: AUDIT_ENTITY,
          entityId: row.id,
          before: { businessCategory: row.businessCategory },
          after: { businessCategory: updated.businessCategory },
        });
      }
      return this.dto(tx, scope, updated);
    });
  }

  /** Planned -> Active (D-P5-10): the project's PM only, after Management approved the baseline budget. */
  activate(projectId: string, body: { expectedVersion: number }): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['planned'],
      to: 'active',
      permission: 'project.activate',
      pmOnly: true,
      action: 'project.activated',
    });
  }

  /** Planned or Active -> On Hold, with a reason. */
  hold(projectId: string, body: { expectedVersion: number; reason: string }): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['planned', 'active'],
      to: 'on_hold',
      permission: 'project.hold',
      action: 'project.held',
      reason: body.reason,
      set: (now) => ({ heldAt: now, holdReason: body.reason }),
    });
  }

  /** On Hold -> Active. Needs the approved baseline like every move into Active. */
  resume(projectId: string, body: { expectedVersion: number }): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['on_hold'],
      to: 'active',
      permission: 'project.hold',
      action: 'project.resumed',
      set: () => ({ heldAt: null, holdReason: null }),
    });
  }

  /** Active -> Awaiting Customer, with a reason (kept in the audit row). */
  awaitCustomer(
    projectId: string,
    body: { expectedVersion: number; reason: string },
  ): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['active'],
      to: 'awaiting_customer',
      permission: 'project.hold',
      action: 'project.awaiting_customer',
      reason: body.reason,
    });
  }

  /** Awaiting Customer -> Active. */
  resumeFromCustomer(projectId: string, body: { expectedVersion: number }): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['awaiting_customer'],
      to: 'active',
      permission: 'project.hold',
      action: 'project.resumed_from_customer',
    });
  }

  /** Active -> UAT. */
  moveToUat(projectId: string, body: { expectedVersion: number }): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['active'],
      to: 'uat',
      permission: 'project.write',
      action: 'project.uat_started',
    });
  }

  /** UAT -> Active, with a reason (P4). */
  revertFromUat(
    projectId: string,
    body: { expectedVersion: number; reason: string },
  ): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['uat'],
      to: 'active',
      permission: 'project.write',
      action: 'project.uat_reverted',
      reason: body.reason,
    });
  }

  /**
   * UAT -> Completed (D-P5-02): refused 409 closure_incomplete until every closure item is done or waived. An open
   * critical UAT observation is refused by projects_guard, mapped to 409 uat_blocker_open.
   */
  complete(projectId: string, body: { expectedVersion: number }): Promise<ProjectDto> {
    return this.move(projectId, body.expectedVersion, {
      from: ['uat'],
      to: 'completed',
      permission: 'project.close',
      action: 'project.completed',
      set: (now) => ({ completedAt: now }),
    });
  }

  /**
   * One closure item open -> done (US-216), by the project's assigned PM only (P6): anyone else who reads the
   * project, even with `project.close`, is refused 403 not_project_manager. The closure rows carry no version of their
   * own in the DTO, so `expectedVersion` is the project's, and the project's version moves.
   */
  async completeClosureItem(
    projectId: string,
    body: { expectedVersion: number; item: ClosureChecklistItem; note?: string | undefined },
  ): Promise<ProjectDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    const now = this.clock();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await lockProject(tx, scope, projectId);
      if (!can(p, 'project.read', refOf(row)).allowed) throw projectNotFound();
      if (row.projectManagerUserId !== p.userId) throw notProjectManager();
      if (row.version !== body.expectedVersion) throw staleVersion();
      this.assertOpenForClosure(row);
      const items = await this.closureItemUpdate(tx, scope, row.id, body.item, {
        state: 'done',
        note: body.note ?? null,
        completedAt: now,
        completedBy: userIdOf(actor),
      });
      const updated = await updateVersioned(tx, projects, row.id, row.version, { updatedAt: now });
      await this.audit.record(tx, {
        action: 'project.closure_item_done',
        entityType: AUDIT_ENTITY,
        entityId: row.id,
        before: { item: body.item, state: 'open' },
        after: { item: body.item, state: items.state, note: items.note },
      });
      return this.dto(tx, scope, updated);
    });
  }

  /** D-P5-15: PMO or Management hand the project to another PM, with a reason. The new PM joins the team. */
  async reassignProjectManager(
    projectId: string,
    body: { expectedVersion: number; projectManagerUserId: string; reason: string },
  ): Promise<ProjectDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.reassign_pm');
    // Lower-cased so the stored PM named in another case is 409 project_manager_unchanged, not a no-op reassignment.
    const projectManagerUserId = body.projectManagerUserId.toLowerCase();
    const now = this.clock();
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await lockProject(tx, scope, projectId);
      assertOnProject(p, 'project.reassign_pm', row);
      if (row.version !== body.expectedVersion) throw staleVersion();
      if (row.status === 'completed' || row.status === 'cancelled') {
        throw conflict('invalid_transition', `A ${row.status} project keeps its Project Manager`);
      }
      if (row.projectManagerUserId === projectManagerUserId) {
        throw conflict('project_manager_unchanged', 'This person already manages the project');
      }
      await assertActiveMember(tx, scope, projectManagerUserId);
      const updated = await updateVersioned(tx, projects, row.id, row.version, {
        projectManagerUserId,
        updatedAt: now,
      });
      await tx
        .insert(projectTeamMembers)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          projectId: row.id,
          userId: projectManagerUserId,
          projectRole: PROJECT_MANAGER_TEAM_ROLE,
        })
        .onConflictDoNothing();
      await this.audit.record(tx, {
        action: 'project.pm_reassigned',
        entityType: AUDIT_ENTITY,
        entityId: row.id,
        before: snapshot(row),
        after: snapshot(updated),
        meta: { reason: body.reason },
      });
      await this.notify?.notifyUser(tx, {
        userId: projectManagerUserId,
        title: `You now manage ${row.code}`,
        body: `${row.name} was handed to you: ${body.reason}`,
        link: `/projects/${row.id}`,
        dedupeKey: `project.pm_reassigned:${row.id}:${updated.version}`,
      });
      return this.dto(tx, scope, updated);
    });
  }

  /**
   * Asks Management to cancel the project (P5, US-207): submits a project_cancellation request (documentId = the
   * project id; facts {projectId, requesterIsFounder}; the requester in separation of duties). The project itself
   * does not change (no version bump): it becomes Cancelled only when the request is approved
   * (ProjectCancellationSubject -> cancelFromApproval), and meanwhile every other status move is refused 409
   * cancellation_pending (X2). Idempotent on the key; every state check runs inside withIdempotency so a replay
   * answers the stored project instead of meeting its own pending request. 409 invalid_transition from a status that
   * cannot be cancelled, 409 cancellation_pending when a request is already open, 422 no_eligible_approver when
   * nobody may approve it (the transaction rolls back, so no request is left), 503 without the approvals engine.
   */
  async requestCancellation(
    projectId: string,
    body: RequestProjectCancellationBody,
    idempotencyKey: string,
  ): Promise<ProjectDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.hold');
    const approvals = this.approvals;
    if (approvals === undefined) {
      throw new ServiceUnavailableException({
        code: 'approvals_unavailable',
        message: 'Cancellation requests cannot be submitted right now',
      });
    }
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await lockProject(tx, scope, projectId);
      assertOnProject(p, 'project.hold', row);
      const result = await withIdempotency(
        tx,
        {
          command: 'project.cancellation_request',
          key: idempotencyKey,
          body: { projectId, ...body },
        },
        async () => {
          if (row.version !== body.expectedVersion) throw staleVersion();
          if (!CANCELLABLE.includes(row.status) || !canMoveProject(row.status, 'cancelled')) {
            throw conflict('invalid_transition', `A ${row.status} project cannot be cancelled`);
          }
          await this.assertNoPendingCancellation(tx, scope, row.id);
          const request = await approvals.submit(tx, {
            documentType: PROJECT_CANCELLATION_DOCUMENT_TYPE,
            documentId: row.id,
            documentNumber: row.code,
            title: `Cancel ${row.code} ${row.name}`,
            snapshot: { projectId: row.id, code: row.code, reason: body.reason },
            facts: {
              projectId: row.id,
              requesterIsFounder: await this.holdsFounder(approvals, tx, scope, p.userId),
            },
            requesterUserId: p.userId,
            sodUserIds: [p.userId],
          });
          if (request.status === 'blocked') {
            throw unprocessable('no_eligible_approver', 'Nobody may approve this cancellation');
          }
          await this.audit.record(tx, {
            action: 'project.cancellation_requested',
            entityType: AUDIT_ENTITY,
            entityId: row.id,
            before: snapshot(row),
            after: snapshot(row),
            meta: { reason: body.reason, approvalRequestId: request.requestId },
          });
          return { status: 200, response: await this.dto(tx, scope, row) };
        },
      );
      return result.response;
    });
  }

  /**
   * A Draft project without a handover (P1, D-P5-01): staff holding `project.create` (Founder, Management, PMO) only,
   * with a reason (422 reason_required when blank), audited as project.created with the reason and source 'manual'.
   * A sales order, when named, must be a confirmed order of the same customer (422 sales_order_not_confirmed /
   * sales_order_customer_mismatch; the composite FK would otherwise fail as an unmapped error); its quotation is
   * linked too. The customer must exist (422 invalid_customer) and the contact, when named, must be one of its
   * contacts (422 invalid_contact). The Project Manager must be an active staff member (422
   * invalid_project_manager). Idempotent on the key (command project.create_manual); every check runs inside
   * withIdempotency so a replay answers the stored project. No project row exists yet to lock first: the new rows are
   * invisible to every other transaction.
   */
  async createManual(body: CreateManualProjectBody, idempotencyKey: string): Promise<ProjectDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.create');
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const result = await withIdempotency(
        tx,
        { command: 'project.create_manual', key: idempotencyKey, body },
        async () => {
          const description = (body.description ?? body.reason ?? '').trim();
          const reason = (body.reason ?? description).trim();
          if (reason.length === 0 || description.length === 0) {
            throw unprocessable('reason_required', 'A project made by hand needs a reason');
          }
          // The contract lower-cases ids at parse; lower-cased again here for a caller that skips the parse. The
          // order's customer is compared as a string below; the other ids reach Postgres uuid columns, which ignore case.
          const customerPartyId = body.customerPartyId?.toLowerCase() || null;
          const projectManagerUserId = body.projectManagerUserId.toLowerCase();
          let quotationId: string | null = null;
          const salesOrderId = body.salesOrderId ?? null;
          if (salesOrderId !== null) {
            const [order] = await tx
              .select({
                status: salesOrders.status,
                customerPartyId: salesOrders.customerPartyId,
                quotationId: salesOrders.quotationId,
              })
              .from(salesOrders)
              .where(scoped(scope).where(salesOrders, eq(salesOrders.id, salesOrderId)));
            if (order === undefined || order.status !== 'confirmed') {
              throw unprocessable(
                'sales_order_not_confirmed',
                'A project can only follow a confirmed sales order',
              );
            }
            if (order.customerPartyId !== customerPartyId) {
              throw unprocessable(
                'sales_order_customer_mismatch',
                'The sales order belongs to another customer',
              );
            }
            quotationId = order.quotationId;
          }
          if (customerPartyId !== null) {
            await this.assertCustomerAndContact(
              tx,
              scope,
              customerPartyId,
              body.customerContactId ?? null,
            );
          } else if (body.customerContactId != null) {
            throw unprocessable('invalid_contact', 'Choose a customer before choosing a contact');
          }
          await assertActiveMember(tx, scope, projectManagerUserId);
          const row = await this.createProjectRows(tx, scope, actor, {
            name: body.name,
            type: body.type,
            businessCategory: body.businessCategory ?? null,
            origin: 'manual',
            customerPartyId,
            customerContactId: body.customerContactId ?? null,
            salesOrderId,
            quotationId,
            manualReason: reason,
            scope: description,
            projectManagerUserId,
          });
          return { status: 201, response: await this.dto(tx, scope, row) };
        },
      );
      return result.response;
    });
  }

  /** Same visibility as get(): the acting entity and the caller's project.read reach. */
  async list(filter: ListProjectsQuery): Promise<{ items: ProjectDto[]; total: number }> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.read');
    const conditions: SQL[] = [];
    const reach = projectReadWhere(p, scope);
    if (reach !== undefined) conditions.push(reach);
    if (filter.status?.length) conditions.push(inArray(projects.status, filter.status));
    if (filter.projectManagerUserId !== undefined) {
      conditions.push(eq(projects.projectManagerUserId, filter.projectManagerUserId));
    }
    if (filter.customerPartyId !== undefined) {
      conditions.push(eq(projects.customerPartyId, filter.customerPartyId));
    }
    if (filter.q) conditions.push(exactMatch(filter.q, [projects.code, projects.name]));
    const where = scoped(scope).where(projects, and(...conditions));
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const total = await tx.$count(projects, where);
        const rows = await tx
          .select()
          .from(projects)
          .where(where)
          .orderBy(
            ...sortOrder(filter.sort, filter.dir, PROJECT_SORT_COLUMNS, projects.id, [
              desc(projects.updatedAt),
              desc(projects.id),
            ]),
          )
          .limit(filter.limit)
          .offset(filter.offset);
        const projectIds = rows.map((row) => row.id);
        const teams = await this.teamsOf(tx, scope, projectIds);
        const closures = await this.closuresOf(tx, scope, projectIds);
        return {
          items: rows.map((row) =>
            this.toDto(row, teams.get(row.id) ?? [], closures.get(row.id) ?? []),
          ),
          total,
        };
      },
      READ_ONLY,
    );
  }

  /** The project as staff read it: team and closure checklist, no cost fields. */
  async get(projectId: string): Promise<ProjectDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, 'project.read');
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(projects)
          .where(
            scoped(scope).where(
              projects,
              and(eq(projects.id, projectId), projectReadWhere(p, scope)),
            ),
          );
        const row = rows[0];
        if (row === undefined) {
          throw projectNotFound();
        }
        return this.dto(tx, scope, row);
      },
      READ_ONLY,
    );
  }

  // ---------------------------------------------------------------------------------- in-tx (other modules)
  // X5: these run in the CALLER's transaction. Each locks the project FOR NO KEY UPDATE itself first, but it cannot
  // retry: the caller should lock the project (lockProject) before its own first audited write, run with
  // `{ audit: 'lazy' }` where it can, and owns the retry of the whole transaction on 40P01 (and the mapping of the
  // projects constraints, mapProjectDbError, including those deferred to its COMMIT). An approval subject runs inside
  // ApprovalsService.act, which already holds the tenant audit lock and retries the decision on 40P01
  // (ACT_TX_TRIES, X-C02): there the project lock is taken after the audit lock, opposite withProjectTx's order, so a
  // deadlock with a concurrent project write is possible and retried by act.

  /** Active -> UAT for the UAT module (U6). */
  async transitionToUat(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    input: { projectId: string },
  ): Promise<ProjectRow> {
    const row = await lockProject(tx, scope, input.projectId);
    return this.applyMove(tx, scope, row, row.version, {
      from: ['active'],
      to: 'uat',
      action: 'project.uat_started',
    });
  }

  /** UAT -> Active for the UAT module (U6), with a reason. */
  async revertFromUatToActive(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    input: { projectId: string; reason: string },
  ): Promise<ProjectRow> {
    const row = await lockProject(tx, scope, input.projectId);
    return this.applyMove(tx, scope, row, row.version, {
      from: ['uat'],
      to: 'active',
      action: 'project.uat_reverted',
      reason: input.reason,
    });
  }

  /** plan_version + 1 when an approved change request changes the plan (U6). Not a status move. */
  async bumpPlanVersion(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    input: { projectId: string; reason: string; changeRequestId?: string | undefined },
  ): Promise<ProjectRow> {
    const row = await lockProject(tx, scope, input.projectId);
    if (row.status === 'completed' || row.status === 'cancelled') {
      throw conflict('invalid_transition', `The plan of a ${row.status} project cannot change`);
    }
    const updated = await updateVersioned(tx, projects, row.id, row.version, {
      planVersion: row.planVersion + 1,
      updatedAt: this.clock(),
    });
    await this.audit.record(tx, {
      action: 'project.plan_version_bumped',
      entityType: AUDIT_ENTITY,
      entityId: row.id,
      before: snapshot(row),
      after: snapshot(updated),
      meta: {
        reason: input.reason,
        changeRequestId: input.changeRequestId?.toLowerCase() ?? null,
      },
    });
    return updated;
  }

  /**
   * The plan and budget effect of an approved change request (U6, B6), in the CR approval's transaction (X5): locks
   * the project FOR NO KEY UPDATE before any write, bumps plan_version (bumpPlanVersion), moves planned_end by
   * `plannedEndDeltaDays` when given (a project without a planned end keeps none; an end before the planned start is
   * 422 invalid_plan_dates), and with a `budget` makes the next revision draft and SUBMITS it to the project_budget
   * workflow (X6: never approves it; Management decides it like any revision). 409 invalid_transition on a completed
   * or cancelled project; the budget writes' own refusals (budget_baseline_not_approved, no_eligible_approver ...)
   * pass through, and 503 approvals_unavailable when a budget is given without the approvals engine.
   * Idempotent on changeRequestId: the result is stored in the meta of the `project.plan_revised` audit row (the
   * audit trail is permanent and not per actor, unlike idempotency_keys); a repeat for the same change request
   * finds that row (after the project lock, so a concurrent repeat waits and then sees it) and answers the stored
   * result with no second bump or revision, even once the project has completed.
   */
  async applyApprovedCrPlanAndBudgetRevision(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: CrPlanAndBudgetRevisionInput,
  ): Promise<CrPlanAndBudgetRevisionResult> {
    // A UUID in any case names the same change request: stored and matched lower-case.
    const changeRequestId = input.changeRequestId.toLowerCase();
    const row = await lockProject(tx, scope, input.projectId);
    const earlier = await this.planRevisionOf(tx, scope, row.id, changeRequestId);
    if (earlier !== null) return earlier;
    if (row.status === 'completed' || row.status === 'cancelled') {
      throw conflict('invalid_transition', `The plan of a ${row.status} project cannot change`);
    }
    const approvals = this.approvals;
    if (input.budget !== undefined && approvals === undefined) {
      throw new ServiceUnavailableException({
        code: 'approvals_unavailable',
        message: 'Budget revisions cannot be submitted right now',
      });
    }
    let updated = await this.bumpPlanVersion(tx, scope, actor, {
      projectId: row.id,
      reason: input.reason,
      changeRequestId,
    });
    const delta = input.plannedEndDeltaDays ?? 0;
    if (delta !== 0 && updated.plannedEnd !== null) {
      const plannedEnd = addDays(updated.plannedEnd, delta);
      if (updated.plannedStart !== null && plannedEnd < updated.plannedStart) {
        throw unprocessable(
          'invalid_plan_dates',
          'The planned end would fall before the planned start',
        );
      }
      updated = await updateVersioned(tx, projects, updated.id, updated.version, {
        plannedEnd,
        updatedAt: this.clock(),
      });
    }
    let budgetId: string | null = null;
    let approvalRequestId: string | null = null;
    if (input.budget !== undefined && approvals !== undefined) {
      const deps = { audit: this.audit, now: this.clock() };
      const draft = await createBudgetDraft(tx, scope, actor, deps, {
        projectId: row.id,
        kind: 'revision',
        budget: input.budget,
        reason: input.reason,
      });
      const submitted = await submitBudgetForApproval(
        tx,
        scope,
        actor,
        { ...deps, approvals },
        { budgetId: draft.budget.id, submittedByUserId: input.submittedByUserId },
      );
      budgetId = submitted.id;
      approvalRequestId = submitted.approvalRequestId;
    }
    const result: CrPlanAndBudgetRevisionResult = {
      planVersion: updated.planVersion,
      plannedEnd: updated.plannedEnd,
      budgetId,
      approvalRequestId,
    };
    await this.audit.record(tx, {
      action: PLAN_REVISED,
      entityType: AUDIT_ENTITY,
      entityId: row.id,
      before: snapshot(row),
      after: snapshot(updated),
      meta: { changeRequestId, reason: input.reason, result },
    });
    return result;
  }

  /**
   * The UAT sign-off item open -> waived on an approved uat_waiver request (D-P5-12, the U6 path). The pre-check is
   * the database's own predicate (project_closure_checklists_waiver, re-checked at commit): an approved uat_waiver
   * request whose document is an approved waiver of THIS project bound to that request. Anything else is 422
   * waiver_not_approved, and the commit-time refusal maps to the same code (pg-errors.ts).
   */
  async markClosureItemWaived(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: { projectId: string; waiverApprovalRequestId: string },
  ): Promise<ProjectRow> {
    const row = await lockProject(tx, scope, input.projectId);
    this.assertOpenForClosure(row);
    const approved = await tx
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .innerJoin(
        uatWaivers,
        and(
          eq(uatWaivers.tenantId, approvalRequests.tenantId),
          eq(uatWaivers.organizationId, approvalRequests.organizationId),
          eq(uatWaivers.id, approvalRequests.documentId),
        ),
      )
      .where(
        scoped(scope).where(
          approvalRequests,
          and(
            eq(approvalRequests.id, input.waiverApprovalRequestId),
            eq(approvalRequests.documentType, UAT_WAIVER_DOCUMENT_TYPE),
            eq(approvalRequests.status, 'approved'),
            eq(uatWaivers.projectId, row.id),
            eq(uatWaivers.status, 'approved'),
            eq(uatWaivers.approvalRequestId, approvalRequests.id),
          ),
        ),
      );
    if (approved.length === 0) {
      throw unprocessable(
        'waiver_not_approved',
        'The waiver request is not an approved UAT waiver',
      );
    }
    const now = this.clock();
    await this.closureItemUpdate(tx, scope, row.id, 'uat_signed_off', {
      state: 'waived',
      waiverApprovalRequestId: input.waiverApprovalRequestId,
      completedAt: now,
      completedBy: userIdOf(actor),
    });
    const updated = await updateVersioned(tx, projects, row.id, row.version, { updatedAt: now });
    await this.audit.record(tx, {
      action: 'project.closure_item_waived',
      entityType: AUDIT_ENTITY,
      entityId: row.id,
      before: { item: 'uat_signed_off', state: 'open' },
      after: {
        item: 'uat_signed_off',
        state: 'waived',
        waiverApprovalRequestId: input.waiverApprovalRequestId,
      },
    });
    return updated;
  }

  /**
   * Stamps baseline_budget_approved_at when Management approved the baseline budget (the budget subject calls it in
   * act()'s transaction). Kept at the first approval: a later stamp is a no-op.
   */
  async recordBaselineApproved(
    tx: DbTransaction,
    scope: TxScope,
    input: { projectId: string; at: Date },
  ): Promise<ProjectRow> {
    const row = await lockProject(tx, scope, input.projectId);
    if (row.baselineBudgetApprovedAt !== null) return row;
    const updated = await updateVersioned(tx, projects, row.id, row.version, {
      baselineBudgetApprovedAt: input.at,
      updatedAt: this.clock(),
    });
    await this.audit.record(tx, {
      action: 'project.baseline_approved',
      entityType: AUDIT_ENTITY,
      entityId: row.id,
      before: snapshot(row),
      after: snapshot(updated),
    });
    return updated;
  }

  /**
   * Cancels the project on an approved project_cancellation request (the cancellation subject's onDecided). Clears
   * held_at and hold_reason in the same UPDATE when the project was on hold (X1, projects_hold_check). Refuses a
   * project that cannot move to Cancelled (completed, cancelled, uat) with 409 invalid_transition. No X2 check: the
   * request deciding here is the pending one. X7: the project's PM gets a bell notice in the same transaction.
   */
  async cancelFromApproval(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    input: { projectId: string; approvalRequestId: string; reason: string },
  ): Promise<ProjectRow> {
    const row = await lockProject(tx, scope, input.projectId);
    const cancelled = await this.applyMove(tx, scope, row, row.version, {
      from: CANCELLABLE,
      to: 'cancelled',
      action: 'project.cancelled',
      reason: input.reason,
      meta: { approvalRequestId: input.approvalRequestId },
      skipPendingCancellation: true,
      set: (now) => ({
        cancelledAt: now,
        cancelReason: input.reason,
        cancelApprovalRequestId: input.approvalRequestId,
        heldAt: null,
        holdReason: null,
      }),
    });
    await this.notify?.notifyUser(tx, {
      userId: cancelled.projectManagerUserId,
      title: `${cancelled.code} was cancelled`,
      body: `Management approved cancelling ${cancelled.name}: ${input.reason}`,
      link: `/projects/${cancelled.id}`,
      dedupeKey: `project.cancelled:${cancelled.id}`,
    });
    return cancelled;
  }

  /**
   * A Draft project with its PM's team row ('Project Manager'), the five closure rows (open) and the default PM
   * states (DEFAULT_PM_STATES, the first one the default), for the handover accept and the manual create.
   * The PRJ number is issued FIRST, not last: projects.code is NOT NULL and every child row references the project,
   * so the number must exist before the first insert. The series row lock is then held for the rest of this short
   * transaction (a few inserts on rows nobody else can see yet), and a rollback returns the number, so no gap.
   */
  async createProjectRows(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: CreateProjectRowsInput,
  ): Promise<ProjectRow> {
    const now = this.clock();
    const { number } = await this.numbering.issue(tx, PROJECT_SERIES, now);
    const inserted = await tx
      .insert(projects)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        code: number,
        name: input.name,
        origin: input.origin,
        type: input.type,
        businessCategory: input.businessCategory ?? null,
        customerPartyId: input.customerPartyId,
        customerContactId: input.customerContactId ?? null,
        salesOrderId: input.salesOrderId ?? null,
        quotationId: input.quotationId ?? null,
        handoverId: input.handoverId ?? null,
        contractId: input.contractId ?? null,
        manualReason: input.manualReason ?? null,
        projectManagerUserId: input.projectManagerUserId,
        departmentId: input.departmentId ?? null,
        scope: input.scope ?? '',
        ...(input.currency === undefined ? {} : { currency: input.currency }),
        ...(input.fxRate === undefined ? {} : { fxRate: input.fxRate }),
        ...(input.contractValue === undefined ? {} : { contractValue: input.contractValue }),
        ...(input.contractValueNpr === undefined
          ? {}
          : { contractValueNpr: input.contractValueNpr }),
        createdBy: userIdOf(actor),
      })
      .returning();
    const row = present(inserted[0] ?? null, 'insert');
    const keys = {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      projectId: row.id,
    };
    await tx.insert(projectTeamMembers).values({
      ...keys,
      userId: input.projectManagerUserId,
      projectRole: PROJECT_MANAGER_TEAM_ROLE,
    });
    await tx
      .insert(projectClosureChecklists)
      .values(CLOSURE_CHECKLIST_ITEMS.map((item) => ({ ...keys, item, state: 'open' as const })));
    await tx.insert(pmStates).values(
      DEFAULT_PM_STATES.map((s, i) => ({
        ...keys,
        name: s.name,
        group: s.group,
        color: s.color,
        sequence: (i + 1) * 65535,
        isDefault: i === 0,
      })),
    );
    await this.audit.record(tx, {
      action: 'project.created',
      entityType: AUDIT_ENTITY,
      entityId: row.id,
      after: {
        code: row.code,
        name: row.name,
        origin: row.origin,
        projectManagerUserId: row.projectManagerUserId,
        salesOrderId: row.salesOrderId,
        handoverId: row.handoverId,
      },
      ...(input.manualReason ? { meta: { reason: input.manualReason, source: input.origin } } : {}),
    });
    return row;
  }

  // ------------------------------------------------------------------------------------------- internals

  /** An HTTP status move: staff, grant, lock, record checks, then applyMove; answers the DTO. */
  private async move(
    projectId: string,
    expectedVersion: number,
    spec: MoveSpec,
  ): Promise<ProjectDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    assertGrant(p, spec.permission);
    return withProjectTx(this.db, scope, actor, async (tx) => {
      const row = await lockProject(tx, scope, projectId);
      assertOnProject(p, spec.permission, row);
      if (spec.pmOnly === true && row.projectManagerUserId !== p.userId) {
        throw notProjectManager();
      }
      const updated = await this.applyMove(tx, scope, row, expectedVersion, spec);
      return this.dto(tx, scope, updated);
    });
  }

  /**
   * The checks and the write of one status move on a locked row: version, X2, the move table, the baseline for a
   * move into Active, the closure checklist for Completed; then the versioned UPDATE and its audit row.
   */
  private async applyMove(
    tx: DbTransaction,
    scope: TxScope,
    row: ProjectRow,
    expectedVersion: number,
    spec: {
      from: readonly ProjectStatus[];
      to: ProjectStatus;
      action: string;
      reason?: string | undefined;
      meta?: Record<string, unknown>;
      skipPendingCancellation?: boolean;
      set?: ((now: Date) => ProjectSet) | undefined;
    },
  ): Promise<ProjectRow> {
    if (row.version !== expectedVersion) throw staleVersion();
    if (spec.skipPendingCancellation !== true) {
      await this.assertNoPendingCancellation(tx, scope, row.id);
    }
    if (!spec.from.includes(row.status) || !canMoveProject(row.status, spec.to)) {
      throw conflict(
        'invalid_transition',
        `The project cannot move from ${row.status} to ${spec.to} this way`,
      );
    }
    if (spec.to === 'active' && row.baselineBudgetApprovedAt === null) {
      throw conflict(
        'project_budget_not_approved',
        'Management has not approved the baseline budget yet',
      );
    }
    if (spec.to === 'completed' && !closureComplete(await this.closure(tx, scope, row.id))) {
      throw conflict(
        'closure_incomplete',
        'Every closure checklist item must be done or waived first',
      );
    }
    const now = this.clock();
    const updated = await updateVersioned(tx, projects, row.id, row.version, {
      status: spec.to,
      updatedAt: now,
      ...(spec.set?.(now) ?? {}),
    });
    await this.audit.record(tx, {
      action: spec.action,
      entityType: AUDIT_ENTITY,
      entityId: row.id,
      before: snapshot(row),
      after: snapshot(updated),
      meta: { ...(spec.reason === undefined ? {} : { reason: spec.reason }), ...spec.meta },
    });
    return updated;
  }

  /** X2: a pending (or blocked) project_cancellation request of the project freezes every other status move. */
  private async assertNoPendingCancellation(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
  ): Promise<void> {
    const pending = await tx
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        scoped(scope).where(
          approvalRequests,
          and(
            eq(approvalRequests.documentType, PROJECT_CANCELLATION_DOCUMENT_TYPE),
            eq(approvalRequests.documentId, projectId),
            inArray(approvalRequests.status, ['pending', 'blocked']),
          ),
        ),
      )
      .limit(1);
    if (pending.length > 0) {
      throw conflict(
        'cancellation_pending',
        'A cancellation request for this project is waiting for a decision',
      );
    }
  }

  /**
   * The stored result of an earlier revision for this change request, from the meta of its project.plan_revised
   * audit row, or null. bos_app reads the audit trail only through audit.read_events (forward pages by id, filtered
   * by entity), so the pages are walked here and the action and change request matched in code. Runs in the
   * caller's transaction, so it also sees a revision made earlier in the same transaction. `changeRequestId` comes
   * lower-cased from its one caller; the stored one is lower-cased here.
   */
  private async planRevisionOf(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    changeRequestId: string,
  ): Promise<CrPlanAndBudgetRevisionResult | null> {
    let cursor: string | null = null;
    for (;;) {
      const page: { rows: { id: string; action: string; meta: unknown }[] } = await tx.execute<{
        id: string;
        action: string;
        meta: unknown;
      }>(sql`SELECT id::text AS id, action, meta
               FROM audit.read_events(${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
                    ${AUDIT_ENTITY}::text, ${projectId}::text, NULL::timestamptz, NULL::timestamptz,
                    ${cursor}::bigint, ${AUDIT_PAGE}::integer)`);
      for (const event of page.rows) {
        if (event.action !== PLAN_REVISED) continue;
        const meta = event.meta as {
          changeRequestId?: unknown;
          result?: CrPlanAndBudgetRevisionResult;
        } | null;
        if (
          typeof meta?.changeRequestId === 'string' &&
          meta.changeRequestId.toLowerCase() === changeRequestId &&
          meta.result !== undefined
        ) {
          return meta.result;
        }
      }
      const last = page.rows.at(-1);
      if (page.rows.length < AUDIT_PAGE || last === undefined) return null;
      cursor = last.id;
    }
  }

  /**
   * The customer is a customer of the tenant (422 invalid_customer) and the contact, when named, is one of that
   * customer's (422 invalid_contact): the projects_customer_party_fk / projects_customer_contact_fk pre-check,
   * so a bad id is a clear refusal rather than a foreign-key failure. Customers and their contacts are tenant-level
   * rows.
   */
  private async assertCustomerAndContact(
    tx: DbTransaction,
    scope: TxScope,
    customerPartyId: string,
    customerContactId: string | null,
  ): Promise<void> {
    const [customer] = await tx
      .select({ role: partyRoles.role })
      .from(partyRoles)
      .where(
        and(
          eq(partyRoles.tenantId, scope.tenantId),
          eq(partyRoles.partyId, customerPartyId),
          eq(partyRoles.role, 'customer'),
        ),
      );
    if (customer === undefined) {
      throw unprocessable('invalid_customer', 'The customer does not exist');
    }
    if (customerContactId === null) return;
    const [contact] = await tx
      .select({ id: partyContacts.id })
      .from(partyContacts)
      .where(
        and(
          eq(partyContacts.tenantId, scope.tenantId),
          eq(partyContacts.partyId, customerPartyId),
          eq(partyContacts.id, customerContactId),
        ),
      );
    if (contact === undefined) {
      throw unprocessable('invalid_contact', 'The contact is not one of this customer');
    }
  }

  /** Whether the user holds the Founder role in the acting entity, read from the engine's own directory. */
  private async holdsFounder(
    approvals: ApprovalsService,
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
  ): Promise<boolean> {
    const probe = WorkflowSpecSchema.parse({
      documentType: PROJECT_CANCELLATION_DOCUMENT_TYPE,
      steps: [{ id: 'probe', kind: 'role', role: 'founder', reason: 'role lookup' }],
    });
    const data = await approvals.loadDirectory(tx, scope, probe);
    return (data.roleMembers.get('founder') ?? []).includes(userId);
  }

  /** The closure checklist changes until the project completes; a cancelled project's checklist is closed too. */
  private assertOpenForClosure(row: ProjectRow): void {
    if (row.status === 'completed') {
      throw conflict(
        'project_completed',
        'The project is completed and its checklist cannot change',
      );
    }
    if (row.status === 'cancelled') {
      throw conflict(
        'invalid_transition',
        'The project is cancelled and its checklist cannot change',
      );
    }
  }

  /** open -> done | waived on one closure row; 409 closure_item_not_open when it is not open. */
  private async closureItemUpdate(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    item: ClosureChecklistItem,
    set: Partial<typeof projectClosureChecklists.$inferInsert>,
  ): Promise<typeof projectClosureChecklists.$inferSelect> {
    const t = projectClosureChecklists;
    const rows = await tx
      .update(t)
      .set({ ...set, version: sql`${t.version} + 1`, updatedAt: this.clock() })
      .where(
        scoped(scope).where(
          t,
          and(eq(t.projectId, projectId), eq(t.item, item), eq(t.state, 'open')),
        ),
      )
      .returning();
    const row = rows[0];
    if (row === undefined) {
      throw conflict('closure_item_not_open', `The closure item ${item} is not open`);
    }
    return row;
  }

  /** The project's team as the DTO shows it, oldest member first. */
  private async teamOf(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
  ): Promise<ProjectTeamMember[]> {
    return (await this.teamsOf(tx, scope, [projectId])).get(projectId) ?? [];
  }

  /** A page's teams in one scoped read; every requested project receives a map entry. */
  private async teamsOf(
    tx: DbTransaction,
    scope: TxScope,
    projectIds: readonly string[],
  ): Promise<Map<string, ProjectTeamMember[]>> {
    const teams = new Map<string, ProjectTeamMember[]>();
    for (const id of projectIds) teams.set(id, []);
    if (projectIds.length === 0) return teams;
    const rows = await tx
      .select()
      .from(projectTeamMembers)
      .where(
        scoped(scope).where(
          projectTeamMembers,
          inArray(projectTeamMembers.projectId, [...projectIds]),
        ),
      )
      .orderBy(
        asc(projectTeamMembers.projectId),
        asc(projectTeamMembers.joinedOn),
        asc(projectTeamMembers.createdAt),
      );
    for (const row of rows) {
      teams.get(row.projectId)?.push({
        userId: row.userId,
        projectRole: row.projectRole,
        joinedOn: row.joinedOn,
      });
    }
    return teams;
  }

  /**
   * updatePlan's team: `team` is the whole team. The PM stays on it, every member is an active staff member, and a
   * member still assigned to a work item is not removed (pm_work_item_assignees_team_member_fk would refuse it).
   * Runs under the project lock.
   */
  private async replaceTeam(
    tx: DbTransaction,
    scope: TxScope,
    row: ProjectRow,
    before: ProjectTeamMember[],
    team: ProjectTeamMember[],
    now: Date,
  ): Promise<void> {
    if (!team.some((m) => m.userId === row.projectManagerUserId)) {
      throw unprocessable(
        'team_missing_project_manager',
        'The Project Manager stays on the team; reassign the project to change its manager',
      );
    }
    for (const member of team) {
      await assertActiveMember(tx, scope, member.userId, {
        code: 'invalid_team_member',
        message: 'Every team member must be an active staff member of this entity',
      });
    }
    const kept = new Set(team.map((m) => m.userId));
    const removed = before.map((m) => m.userId).filter((id) => !kept.has(id));
    if (removed.length > 0) {
      const assigned = await tx
        .select({ userId: pmWorkItemAssignees.userId })
        .from(pmWorkItemAssignees)
        .where(
          scoped(scope).where(
            pmWorkItemAssignees,
            and(
              eq(pmWorkItemAssignees.projectId, row.id),
              inArray(pmWorkItemAssignees.userId, removed),
            ),
          ),
        )
        .limit(1);
      if (assigned.length > 0) {
        throw conflict(
          'team_member_assigned',
          'A team member with assigned work items cannot leave the team; unassign them first',
        );
      }
      await tx
        .delete(projectTeamMembers)
        .where(
          scoped(scope).where(
            projectTeamMembers,
            and(
              eq(projectTeamMembers.projectId, row.id),
              inArray(projectTeamMembers.userId, removed),
            ),
          ),
        );
    }
    for (const member of team) {
      await tx
        .insert(projectTeamMembers)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          projectId: row.id,
          userId: member.userId,
          projectRole: member.projectRole,
          joinedOn: member.joinedOn,
        })
        .onConflictDoUpdate({
          target: [
            projectTeamMembers.tenantId,
            projectTeamMembers.organizationId,
            projectTeamMembers.projectId,
            projectTeamMembers.userId,
          ],
          set: { projectRole: member.projectRole, joinedOn: member.joinedOn, updatedAt: now },
        });
    }
  }

  private async closure(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
  ): Promise<ClosureChecklistEntry[]> {
    return (await this.closuresOf(tx, scope, [projectId])).get(projectId) ?? [];
  }

  /** A page's closure checklists in one scoped read; item order matches the published contract. */
  private async closuresOf(
    tx: DbTransaction,
    scope: TxScope,
    projectIds: readonly string[],
  ): Promise<Map<string, ClosureChecklistEntry[]>> {
    const closures = new Map<string, ClosureChecklistEntry[]>();
    for (const id of projectIds) closures.set(id, []);
    if (projectIds.length === 0) return closures;
    const rows = await tx
      .select()
      .from(projectClosureChecklists)
      .where(
        scoped(scope).where(
          projectClosureChecklists,
          inArray(projectClosureChecklists.projectId, [...projectIds]),
        ),
      );
    const order = (item: string) => CLOSURE_CHECKLIST_ITEMS.findIndex((i) => i === item);
    for (const row of rows.sort(
      (a, b) => a.projectId.localeCompare(b.projectId) || order(a.item) - order(b.item),
    )) {
      closures.get(row.projectId)?.push({
        item: row.item,
        state: row.state,
        waiverApprovalRequestId: row.waiverApprovalRequestId,
        note: row.note,
        completedAt: row.completedAt?.toISOString() ?? null,
        completedByUserId: row.completedBy,
      });
    }
    return closures;
  }

  private async dto(tx: DbTransaction, scope: TxScope, row: ProjectRow): Promise<ProjectDto> {
    return this.toDto(
      row,
      await this.teamOf(tx, scope, row.id),
      await this.closure(tx, scope, row.id),
    );
  }

  private toDto(
    row: ProjectRow,
    team: ProjectTeamMember[],
    closure: ClosureChecklistEntry[],
  ): ProjectDto {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      status: row.status,
      origin: row.origin,
      type: row.type,
      businessCategory: row.businessCategory,
      customerPartyId: row.customerPartyId,
      customerContactId: row.customerContactId,
      salesOrderId: row.salesOrderId,
      quotationId: row.quotationId,
      handoverId: row.handoverId,
      projectManagerUserId: row.projectManagerUserId,
      departmentId: row.departmentId,
      scope: row.scope,
      plannedStart: row.plannedStart,
      plannedEnd: row.plannedEnd,
      contractValue: row.contractValue,
      currency: row.currency,
      contractValueNpr: row.contractValueNpr,
      baselineBudgetApprovedAt: row.baselineBudgetApprovedAt?.toISOString() ?? null,
      planVersion: row.planVersion,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelReason: row.cancelReason,
      team,
      closure,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/**
 * The person must be an active staff member of this entity to manage its project (or, with a code, to join it).
 * The handover applies the same rule to its proposed Project Manager.
 */
export async function assertActiveMember(
  tx: DbTransaction,
  scope: TxScope,
  userId: string,
  refusal: { code: string; message: string } = {
    code: 'invalid_project_manager',
    message: 'The Project Manager must be an active staff member of this entity',
  },
): Promise<void> {
  const rows = await tx.execute<{ ok: number }>(
    sql`SELECT 1 AS ok FROM app.user_entities ue
          JOIN app.users u ON u.tenant_id = ue.tenant_id AND u.id = ue.user_id
         WHERE ue.tenant_id = ${scope.tenantId} AND ue.organization_id = ${scope.organizationId}
           AND ue.user_id = ${userId} AND u.status = 'active'`,
  );
  if (rows.rows.length === 0) {
    throw unprocessable(refusal.code, refusal.message);
  }
}
