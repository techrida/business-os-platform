import {
  attendanceCheckins,
  attendanceDays,
  attendanceDevices,
  attendanceRecalcQueue,
  employees as employeeTable,
  rawAttendanceLogs,
  scoped,
} from '@bos/db';
import {
  AttendanceDayDetailQuerySchema,
  type AttendanceDayDto,
  type AttendanceDayDetailDto,
  type AttendanceDaySource,
  type ListAttendanceDaysQuery,
} from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, between, count, desc, eq, gte, inArray, lte } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { scopeWhereFor } from '../../../platform/authz/authz.service';
import { loadRecordReaders } from '../../../platform/authz/record-reach';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { EmployeesService } from '../../employees/employees.service';
import { displayNameOf, employeeResource } from '../../employees/employees.rules';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { AttendanceCaller } from '../attendance.caller';
import { correctionRefsForDay } from '../corrections/correction-punch.source';
import { AttendanceDaysService, ATTENDANCE_CLOCK } from './attendance-days.service';
import { dayNotFound, assertDaysRange } from './attendance-days.rules';

export interface AttendanceDayRow {
  employeeId: string;
  workDate: string;
  dayKind: 'workday' | 'weekend' | 'holiday';
  status: 'present' | 'half_day' | 'absent' | 'on_leave' | 'holiday' | 'weekend' | 'incomplete';
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  leaveRequestId: string | null;
  exceptionCodes: string[];
}

@Injectable()
export class AttendanceDaysReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly employees: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly days: AttendanceDaysService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async daysBetween(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
    employeeIds?: readonly string[],
  ): Promise<AttendanceDayRow[]> {
    if (employeeIds?.length === 0) return [];
    return await tx
      .select({
        employeeId: attendanceDays.employeeId,
        workDate: attendanceDays.workDate,
        dayKind: attendanceDays.dayKind,
        status: attendanceDays.status,
        workedMinutes: attendanceDays.workedMinutes,
        lateMinutes: attendanceDays.lateMinutes,
        earlyMinutes: attendanceDays.earlyMinutes,
        overtimeMinutes: attendanceDays.overtimeMinutes,
        leaveRequestId: attendanceDays.leaveRequestId,
        exceptionCodes: attendanceDays.exceptionCodes,
      })
      .from(attendanceDays)
      .where(
        scoped(scope).where(
          attendanceDays,
          and(
            gte(attendanceDays.workDate, from),
            lte(attendanceDays.workDate, to),
            employeeIds === undefined
              ? undefined
              : inArray(attendanceDays.employeeId, [...employeeIds]),
          ),
        ),
      )
      .orderBy(asc(attendanceDays.employeeId), asc(attendanceDays.workDate));
  }

  async queuedCountBetween(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<number> {
    const [row] = await tx
      .select({ total: count() })
      .from(attendanceRecalcQueue)
      .where(
        scoped(scope).where(
          attendanceRecalcQueue,
          between(attendanceRecalcQueue.workDate, from, to),
        ),
      );
    return Number(row?.total ?? 0);
  }

  async list(
    query: ListAttendanceDaysQuery,
  ): Promise<{ items: AttendanceDayDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    assertDaysRange(query.from, query.to);
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        let extra: ReturnType<typeof scopeWhereFor> | undefined;
        if (query.view === 'mine' || query.view === 'team') {
          const me = await this.employees.employeeForUser(tx, scope, principal.userId);
          if (me === null) return { items: [], total: 0 };
          if (query.view === 'mine') extra = eq(attendanceDays.employeeId, me.id);
          else {
            const reports = await this.reporting.directReportsOf(
              tx,
              scope,
              me.id,
              kathmanduDateString(this.clock()),
            );
            if (reports.length === 0) return { items: [], total: 0 };
            extra = inArray(attendanceDays.employeeId, reports);
          }
        }
        const where = scoped(scope).where(
          attendanceDays,
          and(
            scopeWhereFor(principal, attendanceDays, 'attendance.read'),
            between(attendanceDays.workDate, query.from, query.to),
            query.status === undefined ? undefined : inArray(attendanceDays.status, query.status),
            query.employeeId === undefined
              ? undefined
              : eq(attendanceDays.employeeId, query.employeeId),
            extra,
          ),
        );
        const [totalRow] = await tx.select({ total: count() }).from(attendanceDays).where(where);
        const rows = await tx
          .select({
            id: attendanceDays.id,
            employeeId: attendanceDays.employeeId,
            workDate: attendanceDays.workDate,
            dayKind: attendanceDays.dayKind,
            shiftId: attendanceDays.shiftId,
            firstIn: attendanceDays.firstIn,
            lastOut: attendanceDays.lastOut,
            workedMinutes: attendanceDays.workedMinutes,
            lateMinutes: attendanceDays.lateMinutes,
            earlyMinutes: attendanceDays.earlyMinutes,
            overtimeMinutes: attendanceDays.overtimeMinutes,
            status: attendanceDays.status,
            leaveRequestId: attendanceDays.leaveRequestId,
            exceptionCodes: attendanceDays.exceptionCodes,
            calcVersion: attendanceDays.calcVersion,
            computedAt: attendanceDays.computedAt,
            periodId: attendanceDays.periodId,
            createdAt: attendanceDays.createdAt,
            updatedAt: attendanceDays.updatedAt,
            employeeNo: employeeTable.employeeNo,
            legalName: employeeTable.legalName,
            preferredName: employeeTable.preferredName,
            userId: employeeTable.userId,
          })
          .from(attendanceDays)
          .innerJoin(
            employeeTable,
            and(
              eq(employeeTable.tenantId, attendanceDays.tenantId),
              eq(employeeTable.organizationId, attendanceDays.organizationId),
              eq(employeeTable.id, attendanceDays.employeeId),
            ),
          )
          .where(where)
          .orderBy(desc(attendanceDays.workDate), asc(employeeTable.employeeNo))
          .limit(query.limit)
          .offset(query.offset);
        const locked = await this.days.lockedDays(tx, scope, query.from, query.to);
        return {
          items: rows.map((row) => toDayDto(row, locked.has(row.workDate))),
          total: Number(totalRow?.total ?? 0),
        };
      },
      READ_ONLY,
    );
  }

  async detail(employeeId: string, query: unknown): Promise<AttendanceDayDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [employeeExists] = await tx
          .select({ id: employeeTable.id })
          .from(employeeTable)
          .where(scoped(scope).where(employeeTable, eq(employeeTable.id, employeeId)))
          .limit(1);
        if (!employeeExists) throw dayNotFound();
        const parsed = AttendanceDayDetailQuerySchema.safeParse(query);
        if (!parsed.success)
          throw new BadRequestException({
            code: 'bad_request',
            message: 'The date must be YYYY-MM-DD',
          });
        const date = parsed.data.date;
        const [row] = await tx
          .select({
            id: attendanceDays.id,
            employeeId: attendanceDays.employeeId,
            workDate: attendanceDays.workDate,
            dayKind: attendanceDays.dayKind,
            shiftId: attendanceDays.shiftId,
            firstIn: attendanceDays.firstIn,
            lastOut: attendanceDays.lastOut,
            workedMinutes: attendanceDays.workedMinutes,
            lateMinutes: attendanceDays.lateMinutes,
            earlyMinutes: attendanceDays.earlyMinutes,
            overtimeMinutes: attendanceDays.overtimeMinutes,
            status: attendanceDays.status,
            leaveRequestId: attendanceDays.leaveRequestId,
            exceptionCodes: attendanceDays.exceptionCodes,
            calcVersion: attendanceDays.calcVersion,
            computedAt: attendanceDays.computedAt,
            periodId: attendanceDays.periodId,
            createdAt: attendanceDays.createdAt,
            updatedAt: attendanceDays.updatedAt,
            sources: attendanceDays.sources,
            employeeNo: employeeTable.employeeNo,
            legalName: employeeTable.legalName,
            preferredName: employeeTable.preferredName,
            userId: employeeTable.userId,
          })
          .from(attendanceDays)
          .innerJoin(
            employeeTable,
            and(
              eq(employeeTable.tenantId, attendanceDays.tenantId),
              eq(employeeTable.organizationId, attendanceDays.organizationId),
              eq(employeeTable.id, attendanceDays.employeeId),
            ),
          )
          .where(
            scoped(scope).where(
              attendanceDays,
              and(eq(attendanceDays.employeeId, employeeId), eq(attendanceDays.workDate, date)),
            ),
          )
          .limit(1);
        if (!row) throw dayNotFound();
        const readers = await loadRecordReaders(tx, scope, attendanceDays, row.id);
        const resource = employeeResource(
          { tenantId: scope.tenantId, organizationId: scope.organizationId, userId: row.userId },
          readers,
        );
        if (!can(principal, 'attendance.read', resource).allowed) throw dayNotFound();
        const mayLocate = can(
          principal,
          'attendance.location.read',
          employeeResource({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            userId: row.userId,
          }),
        ).allowed;
        const sources = (row.sources ?? []) as AttendanceDaySource[];
        const checkinIds = sources
          .filter((source) => source.kind === 'web_checkin')
          .map((source) => source.id);
        const checkins =
          checkinIds.length === 0
            ? []
            : await tx
                .select({
                  id: attendanceCheckins.id,
                  employeeId: attendanceCheckins.employeeId,
                  direction: attendanceCheckins.direction,
                  serverTime: attendanceCheckins.serverTime,
                  workDate: attendanceCheckins.workDate,
                  workMode: attendanceCheckins.workMode,
                  locationStatus: attendanceCheckins.locationStatus,
                  photoStatus: attendanceCheckins.photoStatus,
                  note: attendanceCheckins.note,
                  latitude: attendanceCheckins.latitude,
                  longitude: attendanceCheckins.longitude,
                  accuracyM: attendanceCheckins.accuracyM,
                  photoDocumentId: attendanceCheckins.photoDocumentId,
                })
                .from(attendanceCheckins)
                .where(
                  scoped(scope).where(
                    attendanceCheckins,
                    inArray(attendanceCheckins.id, checkinIds),
                  ),
                )
                .orderBy(asc(attendanceCheckins.serverTime));
        const visibleCheckins = checkins.map((checkin) => ({
          id: checkin.id,
          employeeId: checkin.employeeId,
          direction: checkin.direction,
          serverTime: checkin.serverTime.toISOString(),
          workDate: checkin.workDate,
          workMode: checkin.workMode,
          locationStatus: checkin.locationStatus,
          photoStatus: checkin.photoStatus,
          note: checkin.note,
          ...(mayLocate
            ? {
                latitude: checkin.latitude === null ? null : Number(checkin.latitude),
                longitude: checkin.longitude === null ? null : Number(checkin.longitude),
                accuracyM: checkin.accuracyM === null ? null : Number(checkin.accuracyM),
                photoDocumentId: checkin.photoDocumentId,
              }
            : {}),
        }));
        const mayReadRaw = can(principal, 'attendance.raw.read').allowed;
        let rawPunches:
          | { id: string; punchedAt: Date; deviceName: string; punchType: string | null }[]
          | undefined;
        const deviceIds = sources
          .filter((source) => source.kind === 'device_punch')
          .map((source) => source.id);
        if (mayReadRaw)
          rawPunches =
            deviceIds.length === 0
              ? []
              : await tx
                  .select({
                    id: rawAttendanceLogs.id,
                    punchedAt: rawAttendanceLogs.punchedAt,
                    deviceName: attendanceDevices.name,
                    punchType: rawAttendanceLogs.punchType,
                  })
                  .from(rawAttendanceLogs)
                  .innerJoin(
                    attendanceDevices,
                    and(
                      eq(attendanceDevices.tenantId, rawAttendanceLogs.tenantId),
                      eq(attendanceDevices.organizationId, rawAttendanceLogs.organizationId),
                      eq(attendanceDevices.id, rawAttendanceLogs.deviceId),
                    ),
                  )
                  .where(
                    scoped(scope).where(
                      rawAttendanceLogs,
                      inArray(rawAttendanceLogs.id, deviceIds),
                    ),
                  );
        const locked = (await this.days.lockedDays(tx, scope, date, date)).has(date);
        return {
          ...toDayDto(row, locked),
          sources,
          checkins: visibleCheckins,
          ...(rawPunches === undefined
            ? {}
            : {
                rawPunches: rawPunches.map((punch) => ({
                  id: punch.id,
                  punchedAt: punch.punchedAt.toISOString(),
                  deviceName: punch.deviceName,
                  punchType: punch.punchType,
                })),
              }),
          corrections: await correctionRefsForDay(tx, scope, employeeId, date),
        };
      },
      READ_ONLY,
    );
  }
}

function toDayDto(
  row: {
    id: string;
    employeeId: string;
    workDate: string;
    dayKind: AttendanceDayDto['dayKind'];
    shiftId: string | null;
    firstIn: Date | null;
    lastOut: Date | null;
    workedMinutes: number;
    lateMinutes: number;
    earlyMinutes: number;
    overtimeMinutes: number;
    status: AttendanceDayDto['status'];
    leaveRequestId: string | null;
    exceptionCodes: string[];
    calcVersion: number;
    computedAt: Date;
    periodId: string | null;
    createdAt: Date;
    updatedAt: Date;
    employeeNo: string;
    legalName: string;
    preferredName: string | null;
    userId: string | null;
  },
  locked: boolean,
): AttendanceDayDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    workDate: row.workDate,
    dayKind: row.dayKind,
    shiftId: row.shiftId,
    firstIn: row.firstIn?.toISOString() ?? null,
    lastOut: row.lastOut?.toISOString() ?? null,
    workedMinutes: row.workedMinutes,
    lateMinutes: row.lateMinutes,
    earlyMinutes: row.earlyMinutes,
    overtimeMinutes: row.overtimeMinutes,
    status: row.status,
    leaveRequestId: row.leaveRequestId,
    exceptionCodes: row.exceptionCodes as AttendanceDayDto['exceptionCodes'],
    calcVersion: row.calcVersion,
    computedAt: row.computedAt.toISOString(),
    periodId: row.periodId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    employee: {
      id: row.employeeId,
      employeeNo: row.employeeNo,
      displayName: displayNameOf(row),
      userId: row.userId,
    },
    locked,
  };
}
