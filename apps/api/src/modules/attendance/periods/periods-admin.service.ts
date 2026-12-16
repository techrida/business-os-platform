import {
  PeriodReopenFactsSchema,
  PeriodReopenSnapshotSchema,
  type AttendancePeriodDto,
  type ListAttendancePeriodsQuery,
  type PeriodReopenRequestBody,
  type PeopleVersionBodySchema,
} from '@bos/contracts';
import { attendanceDays, attendancePeriods, scoped } from '@bos/db';
import { bsMonthOfDay, bsMonthRange, kathmanduDateString } from '@bos/locale';
import { ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, desc, eq, gte, lte } from 'drizzle-orm';
import type { z } from 'zod';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { nameIn, personNameMap } from '../../../platform/users/person-names';
import { PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import { ApprovalsService } from '../../approvals/requests.service';
import { AttendanceCaller } from '../attendance.caller';
import { AttendanceDaysReadService } from '../days/attendance-days-read.service';
import { ATTENDANCE_CLOCK } from '../days/attendance-days.service';
import {
  BS_YEAR_MAX,
  BS_YEAR_MIN,
  badPeriodYear,
  forbidden,
  noReopenApprover,
  periodAlreadyLocked,
  periodDaysQueued,
  periodLabel,
  periodNotEnded,
  periodNotFound,
  periodNotLocked,
  reopenAlreadyRequested,
} from './periods.rules';
import { AttendancePeriodsService, type AttendancePeriodRow } from './periods.service';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

export const PERIOD_REOPEN_COMMAND = 'attendance.period.reopen_request';

@Injectable()
export class AttendancePeriodsAdminService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly periods: AttendancePeriodsService,
    private readonly daysRead: AttendanceDaysReadService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: ListAttendancePeriodsQuery): Promise<AttendancePeriodDto[]> {
    const { scope, actor, principal } = this.caller.current();
    const today = kathmanduDateString(this.clock());
    if (
      !can(principal, 'attendance.read', {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      }).allowed
    )
      throw forbidden();
    const bsYear = query.bsYear ?? bsMonthOfDay(today).bsYear;
    if (bsYear < BS_YEAR_MIN || bsYear > BS_YEAR_MAX) throw badPeriodYear();
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.readPeriods(tx, scope, bsYear),
      READ_ONLY,
    );
  }

  async ensure(query: ListAttendancePeriodsQuery): Promise<AttendancePeriodDto[]> {
    const { scope, actor, principal } = this.caller.current();
    const today = kathmanduDateString(this.clock());
    if (
      !can(principal, 'attendance.read', {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      }).allowed
    )
      throw forbidden();
    const bsYear = query.bsYear ?? bsMonthOfDay(today).bsYear;
    if (bsYear < BS_YEAR_MIN || bsYear > BS_YEAR_MAX) throw badPeriodYear();
    return await withTx(this.db, scope, actor, async (tx) => {
      for (let month = 1; month <= 12; month += 1) {
        const range = bsMonthRange(bsYear, month);
        if (range.start > today) break;
        await this.periods.ensurePeriod(tx, scope, bsYear, month);
      }
      return await this.readPeriods(tx, scope, bsYear);
    });
  }

  async lock(id: string, body: PeopleVersionBody): Promise<AttendancePeriodDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    const today = kathmanduDateString(now);
    return await withTx(this.db, scope, actor, async (tx) => {
      const [row] = await tx
        .select()
        .from(attendancePeriods)
        .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, id)))
        .for('update');
      if (row === undefined) throw periodNotFound();
      if (row.status === 'locked') throw periodAlreadyLocked();
      if (row.periodEnd >= today) throw periodNotEnded();
      if ((await this.daysRead.queuedCountBetween(tx, scope, row.periodStart, row.periodEnd)) > 0)
        throw periodDaysQueued();
      await tx
        .update(attendanceDays)
        .set({ periodId: row.id })
        .where(
          scoped(scope).where(
            attendanceDays,
            and(
              gte(attendanceDays.workDate, row.periodStart),
              lte(attendanceDays.workDate, row.periodEnd),
            ),
          ),
        );
      const next = await updateVersioned(tx, attendancePeriods, id, body.expectedVersion, {
        status: 'locked',
        lockCount: row.lockCount + 1,
        lockedBy: principal.userId,
        lockedAt: now,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'attendance.period.locked',
        entityType: 'attendance_periods',
        entityId: id,
        meta: { bsYear: row.bsYear, bsMonth: row.bsMonth },
      });
      return await this.toDto(tx, scope, next);
    });
  }

  async requestReopen(
    id: string,
    body: PeriodReopenRequestBody,
    idempotencyKey: string,
  ): Promise<AttendancePeriodDto> {
    const { scope, actor, principal } = this.caller.current();
    const permission =
      body.scope === 'period_and_register' ? 'attendance.period.lock' : 'payroll_input.lock';
    if (!can(principal, permission).allowed) throw forbidden();
    return await withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: PERIOD_REOPEN_COMMAND,
          key: idempotencyKey,
          body: { id, ...body },
        },
        async () => ({
          status: 200,
          response: await this.requestReopenInTx(tx, scope, principal, id, body),
        }),
      );
      return done.response;
    });
  }

  private async requestReopenInTx(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
    body: PeriodReopenRequestBody,
  ): Promise<AttendancePeriodDto> {
    const [row] = await tx
      .select()
      .from(attendancePeriods)
      .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, id)))
      .for('update');
    if (row === undefined) throw periodNotFound();
    if (row.status !== 'locked') throw periodNotLocked();
    if (row.reopenRequestId !== null) throw reopenAlreadyRequested();
    for (const listener of this.periods.listeners()) {
      const result = await listener.canReopen(tx, scope, id, body.scope);
      if (!result.ok) throw new ConflictException({ code: result.code, message: result.message });
    }
    const label = periodLabel(row.bsYear, row.bsMonth);
    const request = await this.approvals.submit(tx, {
      documentType: PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE,
      documentId: id,
      documentNumber: label,
      title: `Reopen attendance period ${label}`,
      snapshot: PeriodReopenSnapshotSchema.parse({
        periodLabel: label,
        periodStart: row.periodStart,
        periodEnd: row.periodEnd,
        scope: body.scope,
        reason: body.reason,
      }),
      facts: PeriodReopenFactsSchema.parse({ scope: body.scope }),
      requesterUserId: principal.userId,
      submittedByUserId: principal.userId,
      sodUserIds: [principal.userId],
    });
    if (request.status === 'blocked') throw noReopenApprover();
    const next = await updateVersioned(tx, attendancePeriods, id, body.expectedVersion, {
      reopenRequestId: request.requestId,
      updatedAt: new Date(),
    });
    return await this.toDto(tx, scope, next);
  }

  async toDto(
    tx: DbTransaction,
    scope: TxScope,
    row: AttendancePeriodRow,
    names?: ReadonlyMap<string, string>,
  ): Promise<AttendancePeriodDto> {
    const lockedByNameMap = names ?? (await personNameMap(tx, scope.tenantId, [row.lockedBy]));
    return {
      id: row.id,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      bsYear: row.bsYear,
      bsMonth: row.bsMonth,
      status: row.status,
      lockCount: row.lockCount,
      lockedBy: row.lockedBy,
      lockedAt: row.lockedAt?.toISOString() ?? null,
      reopenRequestId: row.reopenRequestId,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      label: periodLabel(row.bsYear, row.bsMonth),
      queuedDays: await this.daysRead.queuedCountBetween(tx, scope, row.periodStart, row.periodEnd),
      registerStatus: null,
      lockedByName: nameIn(lockedByNameMap, row.lockedBy),
    };
  }

  private async readPeriods(
    tx: DbTransaction,
    scope: TxScope,
    bsYear: number,
  ): Promise<AttendancePeriodDto[]> {
    const rows = await tx
      .select()
      .from(attendancePeriods)
      .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.bsYear, bsYear)))
      .orderBy(desc(attendancePeriods.bsMonth));
    const names = await personNameMap(
      tx,
      scope.tenantId,
      rows.map((row) => row.lockedBy),
    );
    return await Promise.all(rows.map((row) => this.toDto(tx, scope, row, names)));
  }
}
