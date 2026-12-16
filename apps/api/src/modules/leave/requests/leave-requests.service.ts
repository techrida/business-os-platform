import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, count, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import type {
  LeaveCancelRequestBody,
  CreateLeaveRequestBody,
  DecideLeaveCancelBody,
  LeaveOverviewDto,
  LeaveRequestDto,
  LeaveRequestInput,
  LeaveRequestPreviewDto,
  ListLeaveRequestsQuery,
  UpdateLeaveRequestBody,
} from '@bos/contracts';
import type { z } from 'zod';
import { PeopleVersionBodySchema } from '@bos/contracts';
import {
  employees,
  leaveRequests,
  leaveTypes,
  leaveTypePolicies,
  holidayYears,
  scoped,
  projects,
  projectTeamMembers,
  leaveBalanceEntries,
  rolePermissions,
} from '@bos/db';
import { addDays, fromHundredths, isEligible, toHundredths } from '@bos/people-rules';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { can, type ResourceRef } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { kathmanduDay } from '../../invoices/invoice-support';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import { LEAVE_CLOCK, LeaveConfigService } from '../leave-config.service';
import { LeaveYearsService } from '../leave-years.service';
import { LeaveBalancesService } from '../leave-balances.service';
import { RetentionService } from '../../people-retention/retention.service';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { AuditService } from '../../../platform/audit/audit.service';
import { LeaveRequestsReadService } from './leave-requests-read.service';
import {
  LEAVE_EDITABLE,
  LEAVE_LIVE,
  LEAVE_ON_LEAVE,
  partsValid,
  spansOverlap,
  countedPerDay,
  leaveTypeNotActive,
  leaveNoRule,
  requestNotEditable,
  requestStatusInvalid,
  leaveOverlap,
  balanceShort,
  notEligible,
  tooLong,
  halfDayNotAllowed,
  cancelNeedsRequest,
} from './leave-requests.rules';
import { pendingDaysByEmployeeType } from './leave-pending';
import { LeaveCaller } from '../leave.caller';
import { RoleKeySchema } from '@bos/contracts';
import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import { LeaveConflictsService } from '../team-calendar/leave-conflicts';
type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

export type LeaveRequestRow = typeof leaveRequests.$inferSelect;
export interface RequestHead {
  row: LeaveRequestRow;
  employeeUserId: string | null;
  typeName: string;
  typeSensitive: boolean;
  typePaid: boolean;
  typeStatus: string;
}

@Injectable()
export class LeaveRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly employees: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly config: LeaveConfigService,
    private readonly years: LeaveYearsService,
    private readonly balances: LeaveBalancesService,
    private readonly calendar: WorkCalendarService,
    private readonly retention: RetentionService,
    private readonly documents: DocumentsService,
    private readonly approvals: ApprovalsService,
    private readonly numbering: NumberingService,
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
    private readonly read: LeaveRequestsReadService,
    private readonly conflicts: LeaveConflictsService,
    @Optional() @Inject(LEAVE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}
  preview(input: LeaveRequestInput): Promise<LeaveRequestPreviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const employeeId = await this.targetEmployee(tx, scope, principal, input);
        const e = await this.evaluate(tx, scope, employeeId, input, null);
        const employee = await this.employees.getEmployeeRef(tx, scope, employeeId);
        return {
          daysCounted: e.count.days,
          skipped: e.count.skipped,
          calendarPublished: e.count.unpublishedBsYears.length === 0,
          evidenceRequired: e.evidenceRequired,
          evidenceUploadAllowed: await this.retention.isSet(tx, scope, 'leave_evidence'),
          balanceBefore: e.balanceBefore,
          balanceAfter: e.balanceAfter,
          conflicts: await this.conflicts.conflictsFor(tx, scope, {
            userId: employee.userId,
            startDate: input.startDate,
            endDate: input.endDate,
          }),
          blockers: e.blockers,
        };
      },
      READ_ONLY,
    );
  }
  create(body: CreateLeaveRequestBody): Promise<LeaveRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const employeeId = await this.targetEmployee(tx, scope, principal, body);
      const e = await this.evaluate(tx, scope, employeeId, body, null);
      if (e.type.status !== 'active') throw leaveTypeNotActive();
      const number = await this.numbering.next(tx, 'LV', this.clock());
      const [row] = await tx
        .insert(leaveRequests)
        .values({
          ...scope,
          number,
          employeeId,
          leaveTypeId: e.type.id,
          startDate: body.startDate,
          endDate: body.endDate,
          startPart: body.startPart,
          endPart: body.endPart,
          daysCounted: e.count.days,
          reason: body.reason ?? null,
          filedBy: principal.userId,
        })
        .returning();
      if (!row) throw new Error('leave request insert returned no row');
      const head = await this.loadHead(tx, scope, row.id, null);
      if (!head) throw new Error('created leave request was not readable');
      return this.toDto(tx, scope, principal, head);
    });
  }
  update(id: string, body: UpdateLeaveRequestBody): Promise<LeaveRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const head = await this.writable(tx, scope, principal, id);
      if (!LEAVE_EDITABLE.includes(head.row.status)) throw requestNotEditable();
      if (body.request.employeeId && body.request.employeeId !== head.row.employeeId)
        throw new BadRequestException({
          code: 'bad_request',
          message: 'A leave request cannot move to another person.',
        });
      const e = await this.evaluate(tx, scope, head.row.employeeId, body.request, id);
      if (e.type.status !== 'active') throw leaveTypeNotActive();
      await updateVersioned(tx, leaveRequests, id, body.expectedVersion, {
        leaveTypeId: e.type.id,
        startDate: body.request.startDate,
        endDate: body.request.endDate,
        startPart: body.request.startPart,
        endPart: body.request.endPart,
        daysCounted: e.count.days,
        reason: body.request.reason ?? null,
        updatedAt: new Date(),
      });
      const next = await this.loadHead(tx, scope, id, null);
      if (!next) throw new Error('updated leave request vanished');
      return this.toDto(tx, scope, principal, next);
    });
  }
  submit(id: string, body: PeopleVersionBody, key: string): Promise<LeaveRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'leave.request.submit', key, body: { id, ...body } },
        async () => ({
          status: 200,
          response: await this.submitInTx(tx, scope, principal, id, body),
        }),
      );
      return done.response;
    });
  }
  cancel(id: string, body: PeopleVersionBody): Promise<LeaveRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const head = await this.writable(tx, scope, principal, id);
      const status = head.row.status;
      if (!['draft', 'returned', 'submitted', 'manager_approved', 'approved'].includes(status))
        throw requestStatusInvalid();
      if (status === 'approved' && head.row.startDate <= kathmanduDay(this.clock()))
        throw cancelNeedsRequest();
      if (['submitted', 'manager_approved'].includes(status) && head.row.approvalRequestId)
        await this.approvals.cancel(
          tx,
          head.row.approvalRequestId,
          'Cancelled by the employee',
          actor,
        );
      if (status === 'approved') {
        await this.returnTakenDays(tx, scope, id, principal.userId);
        await this.queueLeaveDays(tx, scope, head.row.employeeId, head.row.calendarSnapshot);
      }
      await updateVersioned(tx, leaveRequests, id, body.expectedVersion, {
        status: 'cancelled',
        ...(status === 'approved' ? { decidedAt: new Date() } : {}),
        updatedAt: new Date(),
      });
      const updated = await this.loadHead(tx, scope, id, null);
      if (!updated) throw new Error('cancelled leave request vanished');
      return this.toDto(tx, scope, principal, updated);
    });
  }
  askToCancel(id: string, body: LeaveCancelRequestBody): Promise<LeaveRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const head = await this.writable(tx, scope, principal, id);
      if (head.row.status !== 'approved' || head.row.startDate > kathmanduDay(this.clock()))
        throw requestStatusInvalid();
      const next = await updateVersioned(tx, leaveRequests, id, body.expectedVersion, {
        status: 'cancel_requested',
        cancelReason: body.reason,
        updatedAt: new Date(),
      });
      const employee = await this.employees.getEmployeeRef(tx, scope, head.row.employeeId);
      const roleRows = await tx
        .select({ roleKey: rolePermissions.roleKey })
        .from(rolePermissions)
        .where(
          and(
            eq(rolePermissions.tenantId, scope.tenantId),
            eq(rolePermissions.permission, 'leave.balance.adjust'),
          ),
        );
      const roles = new Set<string>(['founder']);
      for (const item of roleRows)
        if (RoleKeySchema.safeParse(item.roleKey).success) roles.add(item.roleKey);
      for (const role of roles)
        await this.notify.notifyRole(tx, role as never, {
          title: `Leave cancellation requested: ${head.row.number}`,
          body: `${employee.displayName} asked to cancel leave ${head.row.number}, which has already started.`,
          link: `/leave/${id}`,
          email: {
            template: 'people.leave.cancel_requested',
            vars: {
              actorName: employee.displayName,
              documentNumber: head.row.number,
              linkPath: `/leave/${id}`,
            },
          },
          dedupeKey: `people.leave.cancel_requested:${id}:${next.version}`,
        });
      const updated = await this.loadHead(tx, scope, id, null);
      if (!updated) throw new Error('leave request vanished after cancel request');
      return this.toDto(tx, scope, principal, updated);
    });
  }
  decideCancel(id: string, body: DecideLeaveCancelBody): Promise<LeaveRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      if (!can(principal, 'leave.balance.adjust').allowed)
        throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
      const head = await this.loadHead(tx, scope, id, 'update');
      if (!head || !(await this.mayRead(tx, scope, principal, head)))
        throw new NotFoundException({ code: 'not_found', message: 'Leave request not found' });
      if (head.row.status !== 'cancel_requested') throw requestStatusInvalid();
      if (body.decision === 'accept') {
        await this.returnTakenDays(tx, scope, id, principal.userId);
        await this.queueLeaveDays(tx, scope, head.row.employeeId, head.row.calendarSnapshot);
      }
      await updateVersioned(tx, leaveRequests, id, body.expectedVersion, {
        status: body.decision === 'accept' ? 'cancelled' : 'approved',
        ...(body.decision === 'accept' ? { decidedAt: new Date() } : {}),
        updatedAt: new Date(),
      });
      const updated = await this.loadHead(tx, scope, id, null);
      if (!updated) throw new Error('leave request vanished after cancellation decision');
      return this.toDto(tx, scope, principal, updated);
    });
  }
  markEvidenceSeen(id: string, body: PeopleVersionBody): Promise<LeaveRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      if (principal.grants.get('leave.sensitive.read') !== 'all')
        throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
      const head = await this.loadHead(tx, scope, id, 'update');
      if (!head)
        throw new NotFoundException({ code: 'not_found', message: 'Leave request not found' });
      if (!['submitted', 'manager_approved', 'returned', 'approved'].includes(head.row.status))
        throw requestStatusInvalid();
      if (head.row.evidenceSeenAt === null) {
        await updateVersioned(tx, leaveRequests, id, body.expectedVersion, {
          evidenceSeenBy: principal.userId,
          evidenceSeenAt: new Date(),
          updatedAt: new Date(),
        });
        await this.audit.record(tx, {
          action: 'leave.evidence.seen',
          entityType: 'leave_requests',
          entityId: id,
          meta: {},
        });
      }
      const updated = await this.loadHead(tx, scope, id, null);
      if (!updated) throw new Error('leave request vanished after evidence acknowledgement');
      return this.toDto(tx, scope, principal, updated);
    });
  }
  list(_query: ListLeaveRequestsQuery): Promise<{ items: LeaveRequestDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const view = _query.view ?? 'mine';
        let employeeIds: string[] | undefined;
        if (view === 'mine') {
          const me = await this.employees.employeeForUser(tx, scope, principal.userId);
          if (!me) return { items: [], total: 0 };
          employeeIds = [me.id];
        } else if (view === 'team') {
          const me = await this.employees.employeeForUser(tx, scope, principal.userId);
          if (!me) return { items: [], total: 0 };
          employeeIds = await this.reporting.directReportsOf(
            tx,
            scope,
            me.id,
            kathmanduDay(this.clock()),
          );
          if (_query.employeeId) employeeIds = employeeIds.filter((id) => id === _query.employeeId);
          if (!employeeIds.length) return { items: [], total: 0 };
        } else {
          if (principal.grants.get('leave.read') !== 'all')
            throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
          if (_query.employeeId) employeeIds = [_query.employeeId];
        }
        const filters = [
          employeeIds ? inArray(leaveRequests.employeeId, employeeIds) : undefined,
          _query.status?.length ? inArray(leaveRequests.status, _query.status) : undefined,
          _query.from ? gte(leaveRequests.endDate, _query.from) : undefined,
          _query.to ? lte(leaveRequests.startDate, _query.to) : undefined,
        ];
        const where = scoped(scope).where(leaveRequests, and(...filters));
        const [totalRow] = await tx.select({ total: count() }).from(leaveRequests).where(where);
        const rows = await tx
          .select({ id: leaveRequests.id })
          .from(leaveRequests)
          .where(where)
          .orderBy(desc(leaveRequests.startDate), desc(leaveRequests.number))
          .limit(_query.limit)
          .offset(_query.offset);
        const items: LeaveRequestDto[] = [];
        for (const item of rows) {
          const head = await this.loadHead(tx, scope, item.id, null);
          if (head && (await this.mayRead(tx, scope, principal, head)))
            items.push(await this.toDto(tx, scope, principal, head));
        }
        return { items, total: totalRow?.total ?? 0 };
      },
      READ_ONLY,
    );
  }
  get(_id: string): Promise<LeaveRequestDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const head = await this.loadHead(tx, scope, _id, null);
        if (!head || !(await this.mayRead(tx, scope, principal, head)))
          throw new NotFoundException({ code: 'not_found', message: 'Leave request not found' });
        return this.toDto(tx, scope, principal, head);
      },
      READ_ONLY,
    );
  }
  overview(): Promise<LeaveOverviewDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const today = kathmanduDay(this.clock());
        const canSeeToday =
          can(principal, 'approvals.definitions.publish').allowed ||
          can(principal, 'leave.balance.adjust').allowed;
        const onLeaveToday = canSeeToday
          ? (await this.read.onLeaveOn(tx, scope, today)).length
          : null;
        let teamLeaveNext14Days: number | null = null;
        const projectWrite = can(principal, 'project.write');
        if (projectWrite.allowed) {
          let owned = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(
              scoped(scope).where(
                projects,
                and(
                  inArray(projects.status, [
                    'planned',
                    'active',
                    'on_hold',
                    'awaiting_customer',
                    'uat',
                  ]),
                  eq(projects.projectManagerUserId, principal.userId),
                ),
              ),
            );
          if (owned.length === 0 && projectWrite.scope === 'all') {
            owned = await tx
              .select({ id: projects.id })
              .from(projects)
              .where(
                scoped(scope).where(
                  projects,
                  inArray(projects.status, [
                    'planned',
                    'active',
                    'on_hold',
                    'awaiting_customer',
                    'uat',
                  ]),
                ),
              );
          }
          const projectIds = owned.map((p) => p.id);
          const members = projectIds.length
            ? await tx
                .selectDistinct({ userId: projectTeamMembers.userId })
                .from(projectTeamMembers)
                .where(
                  scoped(scope).where(
                    projectTeamMembers,
                    inArray(projectTeamMembers.projectId, projectIds),
                  ),
                )
            : [];
          const userIds = members.map((m) => m.userId).filter((id) => id !== principal.userId);
          const staff = userIds.length
            ? await tx
                .select({ id: employees.id })
                .from(employees)
                .where(scoped(scope).where(employees, inArray(employees.userId, userIds)))
            : [];
          const ids = staff.map((e) => e.id);
          if (ids.length) {
            const [result] = await tx
              .select({ n: sql<number>`count(distinct ${leaveRequests.employeeId})::int` })
              .from(leaveRequests)
              .where(
                scoped(scope).where(
                  leaveRequests,
                  and(
                    inArray(leaveRequests.employeeId, ids),
                    inArray(leaveRequests.status, [...LEAVE_ON_LEAVE]),
                    lte(leaveRequests.startDate, addDays(today, 13)),
                    gte(leaveRequests.endDate, today),
                  ),
                ),
              );
            teamLeaveNext14Days = result?.n ?? 0;
          } else teamLeaveNext14Days = 0;
        }
        return { onLeaveToday, teamLeaveNext14Days };
      },
      READ_ONLY,
    );
  }
  loadHead(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: 'update' | 'share' | null,
  ): Promise<RequestHead | null> {
    const ensureLocked = async () => {
      if (!lock) return true;
      const [request] = await tx
        .select({ id: leaveRequests.id })
        .from(leaveRequests)
        .where(scoped(scope).where(leaveRequests, eq(leaveRequests.id, id)))
        .for(lock)
        .limit(1);
      return Boolean(request);
    };
    const query = tx
      .select({
        row: leaveRequests,
        employeeUserId: employees.userId,
        typeName: leaveTypes.name,
        typeSensitive: leaveTypes.sensitive,
        typePaid: leaveTypes.paid,
        typeStatus: leaveTypes.status,
      })
      .from(leaveRequests)
      .innerJoin(
        employees,
        and(
          eq(employees.id, leaveRequests.employeeId),
          eq(employees.tenantId, leaveRequests.tenantId),
          eq(employees.organizationId, leaveRequests.organizationId),
        ),
      )
      .innerJoin(
        leaveTypes,
        and(
          eq(leaveTypes.id, leaveRequests.leaveTypeId),
          eq(leaveTypes.tenantId, leaveRequests.tenantId),
          eq(leaveTypes.organizationId, leaveRequests.organizationId),
        ),
      )
      .where(scoped(scope).where(leaveRequests, eq(leaveRequests.id, id)))
      .limit(1);
    return (async () => {
      if (!(await ensureLocked())) return null;
      const [row] = await query;
      return row ?? null;
    })();
  }

  private ref(scope: TxScope, head: RequestHead): ResourceRef {
    return {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerUserId: head.employeeUserId,
    };
  }
  private async isManagerOf(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    employeeId: string,
  ): Promise<boolean> {
    const me = await this.employees.employeeForUser(tx, scope, principal.userId);
    return (
      me !== null &&
      (await this.reporting.functionalManagerOf(
        tx,
        scope,
        employeeId,
        kathmanduDay(this.clock()),
      )) === me.id
    );
  }
  private async mayRead(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    head: RequestHead,
  ): Promise<boolean> {
    return (
      can(principal, 'leave.read', this.ref(scope, head)).allowed ||
      (can(principal, 'leave.read').allowed &&
        this.isManagerOf(tx, scope, principal, head.row.employeeId))
    );
  }
  private mayWrite(principal: Principal, scope: TxScope, head: RequestHead): boolean {
    return can(principal, 'leave.request', this.ref(scope, head)).allowed;
  }
  private async writable(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
  ): Promise<RequestHead> {
    const head = await this.loadHead(tx, scope, id, 'update');
    if (!head || !this.mayWrite(principal, scope, head))
      throw new NotFoundException({ code: 'not_found', message: 'Leave request not found' });
    return head;
  }
  private async targetEmployee(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    input: LeaveRequestInput,
  ): Promise<string> {
    if (!input.employeeId)
      return (await this.employees.requireEmployeeForUser(tx, scope, principal.userId)).id;
    const ref = await this.employees.getEmployeeRef(tx, scope, input.employeeId);
    if (
      !can(principal, 'leave.request', {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        ownerUserId: ref.userId,
      }).allowed
    )
      throw new NotFoundException({ code: 'not_found', message: 'Employee not found' });
    return ref.id;
  }
  private async evaluate(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    input: LeaveRequestInput,
    selfId: string | null,
  ) {
    if (input.endDate < input.startDate)
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The last day is before the first day.',
      });
    if (!partsValid(input))
      throw new BadRequestException({
        code: 'bad_request',
        message:
          'A half day can start a leave only on its second half and end it only on its first half.',
      });
    const [type] = await tx
      .select()
      .from(leaveTypes)
      .where(scoped(scope).where(leaveTypes, eq(leaveTypes.id, input.leaveTypeId)))
      .limit(1);
    if (!type) throw new NotFoundException({ code: 'not_found', message: 'Leave type not found' });
    const policy = await this.config.policyInForce(tx, scope, type.id, input.startDate);
    const blockers: string[] = [];
    if (type.status !== 'active') blockers.push('leave_type_not_active');
    else if (!policy) blockers.push('leave_type_not_active');
    const count = await this.calendar.workingDaysBetween(
      tx,
      scope,
      input.startDate,
      input.endDate,
      {
        employeeId,
        fromPart: input.startPart,
        toPart: input.endPart,
        countNonWorkingDays: policy?.countNonWorkingDays ?? false,
      },
    );
    if (policy) {
      const [person] = await tx
        .select({
          joinDate: employees.joinDate,
          exitDate: employees.exitDate,
          gender: employees.gender,
          employmentType: employees.employmentType,
        })
        .from(employees)
        .where(scoped(scope).where(employees, eq(employees.id, employeeId)))
        .limit(1);
      if (
        !person ||
        !isEligible(
          policy.eligibility,
          {
            joinDate: person.joinDate,
            exitDate: person.exitDate,
            gender: person.gender,
            employmentType: person.employmentType,
          },
          input.startDate,
        )
      )
        blockers.push('leave_not_eligible');
      if (!policy.allowHalfDay && (input.startPart !== 'full' || input.endPart !== 'full'))
        blockers.push('leave_half_day_not_allowed');
      if (
        policy.maxConsecutiveDays !== null &&
        toHundredths(count.days) > policy.maxConsecutiveDays * 100
      )
        blockers.push('leave_too_long');
    }
    const others = await tx
      .select()
      .from(leaveRequests)
      .where(
        scoped(scope).where(
          leaveRequests,
          and(
            eq(leaveRequests.employeeId, employeeId),
            inArray(leaveRequests.status, [...LEAVE_LIVE]),
            selfId ? ne(leaveRequests.id, selfId) : undefined,
          ),
        ),
      );
    if (others.some((other) => spansOverlap(input, other))) blockers.push('leave_overlap');
    const year = await this.years.yearFor(tx, scope, input.startDate);
    const balance = type.paid
      ? toHundredths(await this.balances.balanceOf(tx, scope, employeeId, type.id, year.id))
      : 0;
    const pending = type.paid
      ? ((
          await pendingDaysByEmployeeType(tx, scope, [employeeId], year.startDate, year.endDate)
        ).get(`${employeeId}:${type.id}`) ?? 0)
      : 0;
    const before = balance - pending;
    const after = before - toHundredths(count.days);
    if (
      type.paid &&
      (!policy?.allowNegative
        ? after < 0
        : policy.negativeLimitDays !== null && after < -toHundredths(policy.negativeLimitDays))
    )
      blockers.push('leave_balance_short');
    const evidenceRequired =
      policy?.evidenceAfterDays != null &&
      toHundredths(count.days) > policy.evidenceAfterDays * 100;
    return {
      type,
      policy,
      count,
      blockers,
      evidenceRequired,
      balanceBefore: fromHundredths(before),
      balanceAfter: fromHundredths(after),
    };
  }
  private async toDto(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    head: RequestHead,
  ): Promise<LeaveRequestDto> {
    const row = head.row;
    const employee = await this.employees.getEmployeeRef(tx, scope, row.employeeId);
    const ref = this.ref(scope, head);
    const sensitive = can(principal, 'leave.sensitive.read', ref).allowed;
    const dto: LeaveRequestDto = {
      id: row.id,
      number: row.number,
      employee: {
        id: employee.id,
        employeeNo: employee.employeeNo,
        displayName: employee.displayName,
        userId: employee.userId,
      },
      startDate: row.startDate,
      endDate: row.endDate,
      startPart: row.startPart,
      endPart: row.endPart,
      daysCounted: row.daysCounted,
      status: row.status,
      paid: head.typePaid,
      approvalRequestId: row.approvalRequestId,
      filedBy: row.filedBy,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      cancelReason: row.cancelReason,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
      calendarSnapshot: row.calendarSnapshot,
      conflicts: row.conflictSnapshot ?? [],
    };
    if (sensitive || !head.typeSensitive) {
      dto.leaveTypeId = row.leaveTypeId;
      dto.leaveTypeName = head.typeName;
    }
    if (sensitive) {
      dto.reason = row.reason;
      dto.evidenceSeenAt = row.evidenceSeenAt?.toISOString() ?? null;
      const [policy] = row.policyId
        ? await tx
            .select({ evidenceAfterDays: leaveTypePolicies.evidenceAfterDays })
            .from(leaveTypePolicies)
            .where(scoped(scope).where(leaveTypePolicies, eq(leaveTypePolicies.id, row.policyId)))
            .limit(1)
        : [];
      dto.evidenceRequired =
        policy?.evidenceAfterDays != null &&
        toHundredths(row.daysCounted) > policy.evidenceAfterDays * 100;
      dto.evidenceUploadAllowed =
        LEAVE_EDITABLE.includes(row.status) &&
        (await this.retention.isSet(tx, scope, 'leave_evidence'));
      dto.evidenceDocumentIds = [
        ...new Set(
          (await this.documents.listForOwner(scope, 'leave_request', row.id, tx)).map(
            (d) => d.documentId,
          ),
        ),
      ];
    }
    return dto;
  }
  private async returnTakenDays(
    tx: DbTransaction,
    scope: TxScope,
    requestId: string,
    createdBy: string | null,
  ): Promise<number> {
    const entries = await tx
      .select()
      .from(leaveBalanceEntries)
      .where(
        scoped(scope).where(
          leaveBalanceEntries,
          and(
            eq(leaveBalanceEntries.sourceType, 'leave_request'),
            eq(leaveBalanceEntries.sourceId, requestId),
            eq(leaveBalanceEntries.entryKind, 'taken'),
          ),
        ),
      );
    let created = 0;
    for (const entry of entries) {
      const result = await this.balances.writeEntry(tx, scope, {
        employeeId: entry.employeeId,
        leaveTypeId: entry.leaveTypeId,
        leaveYearId: entry.leaveYearId,
        entryKind: 'returned',
        days: fromHundredths(-toHundredths(entry.days)),
        effectiveDate: entry.effectiveDate,
        sourceType: 'leave_request',
        sourceId: requestId,
        createdBy,
      });
      if (result.created) created += 1;
    }
    return created;
  }
  private async queueLeaveDays(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    snapshot: LeaveRequestRow['calendarSnapshot'],
  ): Promise<void> {
    if (!snapshot) return;
    const days = snapshot.days
      .filter((day) => day.counted !== '0.00')
      .map((day) => ({ employeeId, workDate: day.date }));
    if (days.length) await enqueueAttendanceRecalc(tx, scope, days, 'leave');
  }
  private async submitInTx(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
    body: PeopleVersionBody,
  ): Promise<LeaveRequestDto> {
    const head = await this.writable(tx, scope, principal, id);
    if (!LEAVE_EDITABLE.includes(head.row.status)) throw requestNotEditable();
    await this.employees.lockEmployee(tx, scope, head.row.employeeId);
    const request: LeaveRequestInput = {
      leaveTypeId: head.row.leaveTypeId,
      startDate: head.row.startDate,
      endDate: head.row.endDate,
      startPart: head.row.startPart,
      endPart: head.row.endPart,
      reason: head.row.reason,
    };
    const e = await this.evaluate(tx, scope, head.row.employeeId, request, id);
    const blocker = e.blockers[0];
    if (blocker === 'leave_type_not_active')
      throw e.type.status !== 'active' ? leaveTypeNotActive() : leaveNoRule();
    if (blocker === 'leave_not_eligible') throw notEligible();
    if (blocker === 'leave_half_day_not_allowed') throw halfDayNotAllowed();
    if (blocker === 'leave_too_long') throw tooLong(e.policy?.maxConsecutiveDays ?? 0);
    if (blocker === 'leave_overlap') throw leaveOverlap();
    if (blocker === 'leave_balance_short') throw balanceShort();
    if (e.count.days === '0.00')
      throw new BadRequestException({
        code: 'bad_request',
        message: 'These dates hold no working day.',
      });
    const calendarId = await this.calendar.ensureDefaultCalendar(tx, scope);
    const rawDays = await this.calendar.daysBetween(
      tx,
      scope,
      request.startDate,
      request.endDate,
      head.row.employeeId,
    );
    const days = countedPerDay(
      rawDays.map(({ date, kind }) => ({ date, kind })),
      request,
      e.policy?.countNonWorkingDays ?? false,
    );
    const yearsInSpan = new Set<number>();
    for (let day = request.startDate; day <= request.endDate; day = addDays(day, 1))
      yearsInSpan.add((await import('@bos/locale')).bsMonthOfDay(day).bsYear);
    const revisions = [];
    for (const bsYear of yearsInSpan) {
      const [holiday] = await tx
        .select({ revision: holidayYears.revision, status: holidayYears.status })
        .from(holidayYears)
        .where(
          scoped(scope).where(
            holidayYears,
            and(eq(holidayYears.calendarId, calendarId), eq(holidayYears.bsYear, bsYear)),
          ),
        )
        .limit(1);
      revisions.push(
        holiday
          ? { bsYear, revision: holiday.revision, published: holiday.status === 'published' }
          : { bsYear, revision: 0, published: false },
      );
    }
    if (
      days.reduce((sum, day) => sum + toHundredths(day.counted), 0) !== toHundredths(e.count.days)
    )
      throw new Error('leave day count mismatch');
    const line = await this.reporting.lineManagerFor(
      tx,
      scope,
      head.row.employeeId,
      request.startDate,
    );
    const facts = { lineManagerUserId: line.userId, days: e.count.days, paid: head.typePaid };
    const employee = await this.employees.getEmployeeRef(tx, scope, head.row.employeeId);
    const conflicts = await this.conflicts.conflictsFor(tx, scope, {
      userId: employee.userId,
      startDate: request.startDate,
      endDate: request.endDate,
    });
    const approval = await this.approvals.submit(tx, {
      documentType: 'leave_request',
      documentId: id,
      documentNumber: head.row.number,
      title: `Leave request ${head.row.number}: ${employee.displayName}, ${request.startDate} to ${request.endDate}`,
      snapshot: {
        employeeName: employee.displayName,
        startDate: request.startDate,
        endDate: request.endDate,
        days: e.count.days,
        paid: head.typePaid,
      },
      facts,
      requesterUserId: head.employeeUserId ?? principal.userId,
      submittedByUserId: principal.userId,
      sodUserIds: [
        ...new Set([head.employeeUserId, principal.userId].filter((v): v is string => v !== null)),
      ],
    });
    if (approval.status === 'blocked')
      throw new UnprocessableEntityException({
        code: 'NO_ELIGIBLE_APPROVER',
        message:
          'Nobody can approve this leave request yet. Ask an administrator to check the approvers.',
      });
    const snapshot = { calendarId, days, holidayRevisions: revisions };
    await updateVersioned(tx, leaveRequests, id, body.expectedVersion, {
      status: 'submitted',
      policyId: e.policy?.id ?? null,
      daysCounted: e.count.days,
      calendarSnapshot: snapshot,
      conflictSnapshot: conflicts,
      submittedAt: this.clock(),
      decidedAt: null,
      approvalRequestId: approval.requestId,
      updatedAt: new Date(),
    });
    const updated = await this.loadHead(tx, scope, id, null);
    if (!updated) throw new Error('submitted leave request vanished');
    return this.toDto(tx, scope, principal, updated);
  }
}
