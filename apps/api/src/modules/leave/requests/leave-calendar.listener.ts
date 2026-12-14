import { Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { RoleKeySchema } from '@bos/contracts';
import { leaveRequests, leaveTypePolicies, rolePermissions, scoped } from '@bos/db';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { personNameMap, nameIn } from '../../../platform/users/person-names';
import { NotifyService } from '../../../platform/notify/notify.service';
import { kathmanduDay } from '../../invoices/invoice-support';
import { LEAVE_ON_LEAVE } from './leave-requests.rules';
import {
  WorkCalendarService,
  type WorkCalendarChange,
  type WorkCalendarChangeListener,
} from '../../work-calendar/work-calendar.service';

@Injectable()
export class LeaveCalendarListener implements WorkCalendarChangeListener {
  readonly key = 'leave.affected_requests';
  constructor(
    private readonly calendar: WorkCalendarService,
    private readonly notify: NotifyService,
  ) {}
  async onCalendarChanged(
    tx: DbTransaction,
    scope: TxScope,
    change: WorkCalendarChange,
  ): Promise<void> {
    const rows = await tx
      .select({
        startDate: leaveRequests.startDate,
        endDate: leaveRequests.endDate,
        startPart: leaveRequests.startPart,
        endPart: leaveRequests.endPart,
        daysCounted: leaveRequests.daysCounted,
        employeeId: leaveRequests.employeeId,
        countNonWorkingDays: leaveTypePolicies.countNonWorkingDays,
      })
      .from(leaveRequests)
      .leftJoin(
        leaveTypePolicies,
        and(
          eq(leaveTypePolicies.id, leaveRequests.policyId),
          eq(leaveTypePolicies.tenantId, leaveRequests.tenantId),
          eq(leaveTypePolicies.organizationId, leaveRequests.organizationId),
        ),
      )
      .where(
        scoped(scope).where(
          leaveRequests,
          and(
            inArray(leaveRequests.status, [...LEAVE_ON_LEAVE]),
            gte(leaveRequests.endDate, change.from),
            change.to === null ? undefined : lte(leaveRequests.startDate, change.to),
          ),
        ),
      );
    let affected = 0;
    for (const row of rows) {
      const current = await this.calendar.workingDaysBetween(
        tx,
        scope,
        row.startDate,
        row.endDate,
        {
          employeeId: row.employeeId,
          fromPart: row.startPart,
          toPart: row.endPart,
          countNonWorkingDays: row.countNonWorkingDays ?? false,
        },
      );
      if (current.days !== row.daysCounted) affected += 1;
    }
    if (!affected) return;
    const ctx = await readTxContext(tx);
    const actorName =
      ctx.actorKind === 'user'
        ? (nameIn(await personNameMap(tx, scope.tenantId, [ctx.actorId]), ctx.actorId) ?? 'Someone')
        : 'Someone';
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
    for (const row of roleRows)
      if (RoleKeySchema.safeParse(row.roleKey).success) roles.add(row.roleKey);
    for (const role of roles) {
      await this.notify.notifyRole(tx, role as never, {
        title: 'Holiday list changed: check approved leave',
        body: `${actorName} changed a published holiday list. ${affected} approved leave requests may now count a different number of days.`,
        link: '/leave/requests',
        email: {
          template: 'people.calendar.republished',
          vars: { actorName, linkPath: '/leave/requests' },
        },
        dedupeKey: `people.calendar.republished:${change.kind}:${change.from}:${change.to ?? 'open'}:${kathmanduDay(new Date())}`,
      });
    }
  }
}
