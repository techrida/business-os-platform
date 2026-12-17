import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { leaveRequests, leaveTypePolicies, leaveTypes, scoped } from '@bos/db';
import { fromHundredths, toHundredths } from '@bos/people-rules';
import type { LeaveCalendarSnapshot } from '@bos/contracts';

import { LEAVE_REQUEST_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import type { ApprovalSubject } from '../../approvals/requests.service';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import { LeaveBalancesService } from '../leave-balances.service';
import { LeaveYearsService } from '../leave-years.service';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { evidenceRequired, requestStatusInvalid } from './leave-requests.rules';
import { LEAVE_REQUEST_OWNER_TYPE } from './leave-request-document.policy';

async function locked(tx: DbTransaction, scope: TxScope, id: string) {
  const [request] = await tx
    .select({ id: leaveRequests.id })
    .from(leaveRequests)
    .where(scoped(scope).where(leaveRequests, eq(leaveRequests.id, id)))
    .for('update')
    .limit(1);
  if (!request) return null;
  const [result] = await tx
    .select({ row: leaveRequests, paid: leaveTypes.paid, policy: leaveTypePolicies })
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
    .where(scoped(scope).where(leaveRequests, eq(leaveRequests.id, id)))
    .limit(1);
  return result;
}

async function daysByYear(
  tx: DbTransaction,
  scope: TxScope,
  years: LeaveYearsService,
  snapshot: LeaveCalendarSnapshot,
) {
  const groups = new Map<
    string,
    { year: { id: string; startDate: string; endDate: string }; hundredths: number }
  >();
  for (const day of snapshot.days) {
    if (day.counted === '0.00') continue;
    let group = [...groups.values()].find(
      (entry) => entry.year.startDate <= day.date && entry.year.endDate >= day.date,
    );
    if (!group) {
      const year = await years.yearFor(tx, scope, day.date);
      group = { year, hundredths: 0 };
      groups.set(year.id, group);
    }
    group.hundredths += toHundredths(day.counted);
  }
  return [...groups.values()].sort((a, b) => a.year.startDate.localeCompare(b.year.startDate));
}

export async function queueLeaveDays(
  tx: DbTransaction,
  scope: TxScope,
  employeeId: string,
  snapshot: LeaveCalendarSnapshot | null,
): Promise<void> {
  if (!snapshot) return;
  const days = snapshot.days
    .filter((day) => day.counted !== '0.00')
    .map((day) => ({ employeeId, workDate: day.date }));
  if (days.length) await enqueueAttendanceRecalc(tx, scope, days, 'leave');
}

@Injectable()
export class LeaveRequestSubject implements ApprovalSubject {
  readonly documentType = LEAVE_REQUEST_DOCUMENT_TYPE;
  constructor(
    private readonly balances: LeaveBalancesService,
    private readonly years: LeaveYearsService,
    private readonly documents: DocumentsService,
  ) {}

  async onStepDecided(
    tx: DbTransaction,
    documentId: string,
    step: { seq: number; stepKey: string; deciderUserId: string; decidedAt: Date },
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const head = await locked(tx, scope, documentId);
    if (!head) throw requestStatusInvalid();
    if (step.stepKey === 'line_manager' && head.row.status === 'submitted') {
      await tx
        .update(leaveRequests)
        .set({
          status: 'manager_approved',
          version: sql`${leaveRequests.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(leaveRequests, eq(leaveRequests.id, documentId)));
    }
  }

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const head = await locked(tx, scope, documentId);
    if (!head) throw requestStatusInvalid();
    const row = head.row;
    if (outcome === 'approved') {
      if (!['submitted', 'manager_approved'].includes(row.status)) throw requestStatusInvalid();
      const evidenceIsRequired =
        head.policy?.evidenceAfterDays != null &&
        toHundredths(row.daysCounted) > head.policy.evidenceAfterDays * 100;
      if (evidenceIsRequired && row.evidenceSeenAt === null) {
        const versions = await this.documents.listForOwner(
          scope,
          LEAVE_REQUEST_OWNER_TYPE,
          documentId,
          tx,
        );
        const latest = new Map<string, (typeof versions)[number]>();
        for (const version of versions) {
          if (version.status !== 'rejected') latest.set(version.documentId, version);
        }
        if (![...latest.values()].some((version) => version.status === 'clean'))
          throw evidenceRequired();
      }
      const snapshot = row.calendarSnapshot;
      if (head.paid && snapshot) {
        for (const part of await daysByYear(tx, scope, this.years, snapshot)) {
          if (part.hundredths <= 0) continue;
          await this.balances.writeEntry(tx, scope, {
            employeeId: row.employeeId,
            leaveTypeId: row.leaveTypeId,
            leaveYearId: part.year.id,
            entryKind: 'taken',
            days: fromHundredths(-part.hundredths),
            effectiveDate:
              row.startDate > part.year.startDate ? row.startDate : part.year.startDate,
            sourceType: 'leave_request',
            sourceId: documentId,
            createdBy: null,
          });
        }
      }
      await tx
        .update(leaveRequests)
        .set({
          status: 'approved',
          decidedAt: new Date(),
          version: sql`${leaveRequests.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(leaveRequests, eq(leaveRequests.id, documentId)));
      await queueLeaveDays(tx, scope, row.employeeId, snapshot);
      return;
    }
    if (!['submitted', 'manager_approved'].includes(row.status)) throw requestStatusInvalid();
    await tx
      .update(leaveRequests)
      .set({
        status: outcome,
        ...(outcome === 'rejected' ? { decidedAt: new Date() } : {}),
        version: sql`${leaveRequests.version} + 1`,
        updatedAt: new Date(),
      })
      .where(scoped(scope).where(leaveRequests, eq(leaveRequests.id, documentId)));
  }

  link(_tx: DbTransaction, documentId: string): Promise<string | undefined> {
    return Promise.resolve(`/leave/${documentId}`);
  }
}
