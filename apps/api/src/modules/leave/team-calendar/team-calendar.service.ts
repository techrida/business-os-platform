import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import {
  LEAVE_TEAM_CALENDAR_STATUSES,
  type LeaveTeamCalendarDto,
  type LeaveTeamCalendarQuery,
} from '@bos/contracts';
import { employees as employeeTable, leaveRequests, leaveTypes, scoped } from '@bos/db';
import { bsMonthRange, kathmanduDateString } from '@bos/locale';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { DB } from '../../../platform/db/db.module';
import { type Db, READ_ONLY, withTx } from '../../../platform/db/tx';
import { employeeResource, displayNameOf } from '../../employees/employees.rules';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { bsLabelOf } from '../../work-calendar/work-calendar.rules';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import { LeaveCaller } from '../leave.caller';
import { LeaveConflictsService } from './leave-conflicts';

export const LEAVE_TEAM_CLOCK = Symbol('LEAVE_TEAM_CLOCK');

@Injectable()
export class LeaveTeamCalendarService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly employees: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly calendar: WorkCalendarService,
    private readonly conflicts: LeaveConflictsService,
    @Optional() @Inject(LEAVE_TEAM_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async month(query: LeaveTeamCalendarQuery): Promise<LeaveTeamCalendarDto> {
    const { scope, actor, principal } = this.caller.current();
    const bsYear = Number(query.month.slice(0, 4));
    const bsMonth = Number(query.month.slice(5, 7));
    let from: string;
    let to: string;
    try {
      ({ start: from, end: to } = bsMonthRange(bsYear, bsMonth));
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new BadRequestException({
        code: 'bad_request',
        message: 'Dates must fall between BS 2000 and BS 2090',
      });
    }

    const today = kathmanduDateString(this.clock());
    const reportingDay = today < from ? from : today > to ? to : today;

    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const days = (await this.calendar.daysBetween(tx, scope, from, to)).map((day) => ({
          date: day.date,
          bs: bsLabelOf(day.date),
          kind: day.kind,
          holidayName: day.holidayName,
          published: day.published,
        }));
        const empty = (): LeaveTeamCalendarDto => ({
          month: query.month,
          from,
          to,
          days,
          rows: [],
        });

        const me = await this.employees.employeeForUser(tx, scope, principal.userId);
        if (me === null) return empty();

        const reportIds = await this.reporting.directReportsOf(tx, scope, me.id, reportingDay);
        if (reportIds.length === 0) return empty();

        const peopleRows = await tx
          .select({
            id: employeeTable.id,
            employeeNo: employeeTable.employeeNo,
            legalName: employeeTable.legalName,
            preferredName: employeeTable.preferredName,
            userId: employeeTable.userId,
          })
          .from(employeeTable)
          .where(scoped(scope).where(employeeTable, inArray(employeeTable.id, reportIds)));
        const people = peopleRows
          .map((row) => ({
            employee: {
              id: row.id,
              employeeNo: row.employeeNo,
              displayName: displayNameOf(row),
              userId: row.userId,
            },
          }))
          .sort(
            (left, right) =>
              left.employee.displayName.localeCompare(right.employee.displayName) ||
              left.employee.employeeNo.localeCompare(right.employee.employeeNo),
          );
        const byId = new Map(people.map((person) => [person.employee.id, person.employee]));

        const requests = await tx
          .select({
            id: leaveRequests.id,
            employeeId: leaveRequests.employeeId,
            startDate: leaveRequests.startDate,
            endDate: leaveRequests.endDate,
            status: leaveRequests.status,
            typeName: leaveTypes.name,
            sensitive: leaveTypes.sensitive,
          })
          .from(leaveRequests)
          .innerJoin(
            leaveTypes,
            and(
              eq(leaveTypes.tenantId, leaveRequests.tenantId),
              eq(leaveTypes.organizationId, leaveRequests.organizationId),
              eq(leaveTypes.id, leaveRequests.leaveTypeId),
            ),
          )
          .where(
            scoped(scope).where(
              leaveRequests,
              and(
                inArray(leaveRequests.employeeId, reportIds),
                inArray(leaveRequests.status, [...LEAVE_TEAM_CALENDAR_STATUSES]),
                lte(leaveRequests.startDate, to),
                gte(leaveRequests.endDate, from),
              ),
            ),
          )
          .orderBy(asc(leaveRequests.startDate), asc(leaveRequests.id));

        const conflictMap = await this.conflicts.conflictsForMany(
          tx,
          scope,
          requests.map((request) => ({
            key: request.id,
            userId: byId.get(request.employeeId)?.userId ?? null,
            startDate: request.startDate,
            endDate: request.endDate,
          })),
        );

        const entriesByEmployee = new Map<
          string,
          LeaveTeamCalendarDto['rows'][number]['entries']
        >();
        for (const request of requests) {
          const employee = byId.get(request.employeeId);
          if (employee === undefined) continue;
          const mayReadType =
            !request.sensitive ||
            can(
              principal,
              'leave.sensitive.read',
              employeeResource({
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                userId: employee.userId,
              }),
            ).allowed;
          const entries = entriesByEmployee.get(request.employeeId) ?? [];
          entries.push({
            requestId: request.id,
            startDate: request.startDate,
            endDate: request.endDate,
            status: request.status,
            label: mayReadType ? request.typeName : 'Leave',
            conflicts: conflictMap.get(request.id) ?? [],
          });
          entriesByEmployee.set(request.employeeId, entries);
        }

        return {
          month: query.month,
          from,
          to,
          days,
          rows: people.map((person) => ({
            employee: person.employee,
            entries: entriesByEmployee.get(person.employee.id) ?? [],
          })),
        };
      },
      READ_ONLY,
    );
  }
}
