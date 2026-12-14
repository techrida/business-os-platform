import { leaveRequests, leaveTypePolicies, leaveTypes, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, gte, inArray, lte, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { partOn, LEAVE_ON_LEAVE, LEAVE_PENDING } from './leave-requests.rules';

export interface ApprovedLeaveDay {
  employeeId: string;
  date: string;
  requestId: string;
  part: 'full' | 'first_half' | 'second_half';
  paid: boolean;
  payrollImpact: 'none' | 'unpaid_deduction';
}

@Injectable()
export class LeaveRequestsReadService {
  constructor(@Inject(DB) private readonly db: Db) {}
  async approvedDaysBetween(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
    employeeIds?: readonly string[],
  ): Promise<ApprovedLeaveDay[]> {
    if (employeeIds?.length === 0) return [];
    const rows = await tx
      .select({
        id: leaveRequests.id,
        employeeId: leaveRequests.employeeId,
        startDate: leaveRequests.startDate,
        endDate: leaveRequests.endDate,
        startPart: leaveRequests.startPart,
        endPart: leaveRequests.endPart,
        calendarSnapshot: leaveRequests.calendarSnapshot,
        paid: leaveTypes.paid,
        payrollImpact: leaveTypePolicies.payrollImpact,
      })
      .from(leaveRequests)
      .innerJoin(
        leaveTypes,
        and(
          eq(leaveTypes.id, leaveRequests.leaveTypeId),
          eq(leaveTypes.tenantId, leaveRequests.tenantId),
          eq(leaveTypes.organizationId, leaveRequests.organizationId),
        ),
      )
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
            lte(leaveRequests.startDate, to),
            gte(leaveRequests.endDate, from),
            employeeIds ? inArray(leaveRequests.employeeId, [...employeeIds]) : undefined,
          ),
        ),
      );
    const result: ApprovedLeaveDay[] = [];
    for (const row of rows) {
      const snap = row.calendarSnapshot as { days?: { date: string; counted: string }[] } | null;
      for (const day of snap?.days ?? [])
        if (day.counted !== '0.00' && from <= day.date && day.date <= to)
          result.push({
            employeeId: row.employeeId,
            date: day.date,
            requestId: row.id,
            part:
              partOn(
                {
                  startDate: row.startDate,
                  endDate: row.endDate,
                  startPart: row.startPart as 'full' | 'first_half' | 'second_half',
                  endPart: row.endPart as 'full' | 'first_half' | 'second_half',
                },
                day.date,
              ) ?? 'full',
            paid: row.paid,
            payrollImpact: row.payrollImpact ?? 'none',
          });
    }
    return result.sort(
      (a, b) => a.employeeId.localeCompare(b.employeeId) || a.date.localeCompare(b.date),
    );
  }
  async pendingCountBetween(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<{ employeeId: string; count: number }[]> {
    return tx
      .select({ employeeId: leaveRequests.employeeId, count: sql<number>`count(*)::int` })
      .from(leaveRequests)
      .where(
        scoped(scope).where(
          leaveRequests,
          and(
            inArray(leaveRequests.status, [...LEAVE_PENDING]),
            lte(leaveRequests.startDate, to),
            gte(leaveRequests.endDate, from),
          ),
        ),
      )
      .groupBy(leaveRequests.employeeId)
      .orderBy(asc(leaveRequests.employeeId));
  }
  async onLeaveOn(
    tx: DbTransaction,
    scope: TxScope,
    day: string,
    employeeIds?: readonly string[],
  ): Promise<string[]> {
    if (employeeIds?.length === 0) return [];
    const rows = await tx
      .selectDistinct({ employeeId: leaveRequests.employeeId })
      .from(leaveRequests)
      .where(
        scoped(scope).where(
          leaveRequests,
          and(
            inArray(leaveRequests.status, [...LEAVE_ON_LEAVE]),
            lte(leaveRequests.startDate, day),
            gte(leaveRequests.endDate, day),
            employeeIds ? inArray(leaveRequests.employeeId, [...employeeIds]) : undefined,
          ),
        ),
      )
      .orderBy(asc(leaveRequests.employeeId));
    return rows.map((row) => row.employeeId);
  }
}
