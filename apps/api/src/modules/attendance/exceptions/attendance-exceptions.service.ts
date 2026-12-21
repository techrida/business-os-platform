import {
  attendanceDays,
  attendanceDeviceUsers,
  attendancePeriods,
  employees as employeeTable,
  rawAttendanceLogs,
  scoped,
} from '@bos/db';
import type { AttendanceExceptionDto, ListAttendanceExceptionsQuery } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, gte, inArray, lte, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { AttendanceCaller } from '../attendance.caller';
import { employeeOfPunch } from '../days/attendance-days.rules';
import { displayNameOf } from '../../employees/employees.rules';
import {
  afterLockDetail,
  ATTENDANCE_EXCEPTIONS_MAX_ROWS,
  dayExceptionDetail,
  dayLink,
  DAY_EXCEPTION_KINDS,
  kindsAsked,
  periodWindow,
  UNMAPPED_LINK,
  unmappedDetail,
  type DayExceptionKind,
} from './attendance-exceptions.rules';

interface UnmappedPunchRow {
  [key: string]: unknown;
  deviceUserId: string;
  deviceName: string;
  punches: number;
}

interface ExceptionEmployeeRow {
  id: string;
  employeeNo: string;
  legalName: string;
  preferredName: string | null;
  userId: string | null;
}

interface LockedPunchGroup {
  employeeId: string | null;
  workDate: string;
  punches: number;
}

function employeeRef(row: ExceptionEmployeeRow): NonNullable<AttendanceExceptionDto['employee']> {
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    displayName: displayNameOf(row),
    userId: row.userId,
  };
}

@Injectable()
export class AttendanceExceptionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
  ) {}

  async list(query: ListAttendanceExceptionsQuery): Promise<AttendanceExceptionDto[]> {
    const { scope, actor } = this.caller.current();
    const window = periodWindow(query.period);
    const kinds = kindsAsked(query.kind);
    const out: AttendanceExceptionDto[] = [];

    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const dayKinds = DAY_EXCEPTION_KINDS.filter((kind) => kinds.includes(kind));
        const dayRows = new Map<DayExceptionKind, AttendanceExceptionDto[]>(
          dayKinds.map((kind) => [kind, []]),
        );

        if (dayKinds.length > 0) {
          const codeArray = sql.raw(
            `ARRAY[${dayKinds.map((kind) => `'${kind}'`).join(',')}]::text[]`,
          );
          const rows = await tx
            .select({
              employeeId: attendanceDays.employeeId,
              workDate: attendanceDays.workDate,
              firstIn: attendanceDays.firstIn,
              lateMinutes: attendanceDays.lateMinutes,
              exceptionCodes: attendanceDays.exceptionCodes,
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
                and(
                  gte(attendanceDays.workDate, window.start),
                  lte(attendanceDays.workDate, window.end),
                  sql`${attendanceDays.exceptionCodes} && ${codeArray}`,
                ),
              ),
            )
            .orderBy(asc(attendanceDays.workDate), asc(employeeTable.employeeNo))
            .limit(ATTENDANCE_EXCEPTIONS_MAX_ROWS * DAY_EXCEPTION_KINDS.length);

          for (const row of rows) {
            for (const kind of dayKinds) {
              const result = dayRows.get(kind);
              if (result === undefined || result.length >= ATTENDANCE_EXCEPTIONS_MAX_ROWS) continue;
              if (!row.exceptionCodes.includes(kind)) continue;
              result.push({
                kind,
                employee: employeeRef({
                  id: row.employeeId,
                  employeeNo: row.employeeNo,
                  legalName: row.legalName,
                  preferredName: row.preferredName,
                  userId: row.userId,
                }),
                workDate: row.workDate,
                detail: dayExceptionDetail(kind, row),
                link: dayLink(row.employeeId, row.workDate),
              });
            }
          }
        }

        let unmappedRows: AttendanceExceptionDto[] = [];
        if (kinds.includes('unmapped_punches')) {
          const { rows } = await tx.execute<UnmappedPunchRow>(sql`
            SELECT r.device_user_id AS "deviceUserId",
                   d.name AS "deviceName",
                   count(*)::int AS punches
              FROM app.raw_attendance_logs r
              JOIN app.attendance_devices d
                ON d.tenant_id = r.tenant_id
               AND d.organization_id = r.organization_id
               AND d.id = r.device_id
             WHERE r.tenant_id = ${scope.tenantId}
               AND r.organization_id = ${scope.organizationId}
               AND (r.punched_at AT TIME ZONE 'Asia/Kathmandu')::date
                   BETWEEN ${window.start}::date AND ${window.end}::date
               AND NOT EXISTS (
                 SELECT 1
                   FROM app.attendance_device_users m
                  WHERE m.tenant_id = r.tenant_id
                    AND m.organization_id = r.organization_id
                    AND m.device_user_id = r.device_user_id
                    AND (m.device_id = r.device_id OR m.device_id IS NULL)
                    AND m.effective_from <= (r.punched_at AT TIME ZONE 'Asia/Kathmandu')::date
                    AND (m.effective_to IS NULL
                         OR m.effective_to >= (r.punched_at AT TIME ZONE 'Asia/Kathmandu')::date)
               )
             GROUP BY r.device_id, d.name, r.device_user_id
             ORDER BY count(*) DESC, r.device_user_id
             LIMIT ${ATTENDANCE_EXCEPTIONS_MAX_ROWS}
          `);
          unmappedRows = rows.map((row) => ({
            kind: 'unmapped_punches',
            employee: null,
            workDate: null,
            detail: unmappedDetail(row),
            link: UNMAPPED_LINK,
          }));
        }

        let afterLockRows: AttendanceExceptionDto[] = [];
        if (kinds.includes('punch_after_lock')) {
          const [period] = await tx
            .select({ status: attendancePeriods.status, lockedAt: attendancePeriods.lockedAt })
            .from(attendancePeriods)
            .where(
              scoped(scope).where(
                attendancePeriods,
                and(
                  eq(attendancePeriods.bsYear, window.bsYear),
                  eq(attendancePeriods.bsMonth, window.bsMonth),
                ),
              ),
            )
            .limit(1);

          if (period?.status === 'locked' && period.lockedAt !== null) {
            const logs = await tx
              .select({
                deviceId: rawAttendanceLogs.deviceId,
                deviceUserId: rawAttendanceLogs.deviceUserId,
                punchedAt: rawAttendanceLogs.punchedAt,
              })
              .from(rawAttendanceLogs)
              .where(
                scoped(scope).where(
                  rawAttendanceLogs,
                  and(
                    sql`(${rawAttendanceLogs.punchedAt} AT TIME ZONE 'Asia/Kathmandu')::date BETWEEN ${window.start}::date AND ${window.end}::date`,
                    gt(rawAttendanceLogs.receivedAt, period.lockedAt),
                  ),
                ),
              )
              .orderBy(asc(rawAttendanceLogs.punchedAt))
              .limit(5000);

            let mappings: (typeof attendanceDeviceUsers.$inferSelect)[] = [];
            if (logs.length > 0) {
              mappings = await tx
                .select()
                .from(attendanceDeviceUsers)
                .where(
                  scoped(scope).where(
                    attendanceDeviceUsers,
                    inArray(attendanceDeviceUsers.deviceUserId, [
                      ...new Set(logs.map((log) => log.deviceUserId)),
                    ]),
                  ),
                );
            }

            const groups = new Map<string, LockedPunchGroup>();
            for (const log of logs) {
              const workDate = kathmanduDateString(log.punchedAt);
              const employeeId = employeeOfPunch(
                { deviceId: log.deviceId, deviceUserId: log.deviceUserId, day: workDate },
                mappings,
              );
              const key = `${employeeId ?? '-'}|${workDate}`;
              const group = groups.get(key);
              if (group === undefined) groups.set(key, { employeeId, workDate, punches: 1 });
              else group.punches += 1;
            }

            const employeeIds = [
              ...new Set(
                [...groups.values()]
                  .map((group) => group.employeeId)
                  .filter((employeeId): employeeId is string => employeeId !== null),
              ),
            ];
            let employees: ExceptionEmployeeRow[] = [];
            if (employeeIds.length > 0) {
              employees = await tx
                .select({
                  id: employeeTable.id,
                  employeeNo: employeeTable.employeeNo,
                  legalName: employeeTable.legalName,
                  preferredName: employeeTable.preferredName,
                  userId: employeeTable.userId,
                })
                .from(employeeTable)
                .where(scoped(scope).where(employeeTable, inArray(employeeTable.id, employeeIds)));
            }
            const employeeById = new Map(employees.map((employee) => [employee.id, employee]));

            afterLockRows = [...groups.values()]
              .slice(0, ATTENDANCE_EXCEPTIONS_MAX_ROWS)
              .map((group) => {
                const employee =
                  group.employeeId === null ? undefined : employeeById.get(group.employeeId);
                return {
                  kind: 'punch_after_lock',
                  employee: employee === undefined ? null : employeeRef(employee),
                  workDate: group.workDate,
                  detail: afterLockDetail(group.punches),
                  link:
                    group.employeeId === null
                      ? UNMAPPED_LINK
                      : dayLink(group.employeeId, group.workDate),
                };
              });
          }
        }

        for (const kind of kinds) {
          if (dayRows.has(kind as DayExceptionKind)) {
            out.push(...(dayRows.get(kind as DayExceptionKind) ?? []));
          } else if (kind === 'unmapped_punches') {
            out.push(...unmappedRows);
          } else if (kind === 'punch_after_lock') {
            out.push(...afterLockRows);
          }
        }
      },
      READ_ONLY,
    );

    return out;
  }
}
