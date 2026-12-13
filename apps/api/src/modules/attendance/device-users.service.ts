// The dated mapping of a device's user ids to employees (P7 unit H17): list, unmapped device users, create and
// edit. A mapping with a device applies to that device; one with no device applies to every device (the NULL key
// of the exclusion constraint). Every write requeues the punch days it may change.
import {
  type AttendanceDeviceUserDto,
  type CreateAttendanceDeviceUserBody,
  type ListAttendanceDeviceUsersQuery,
  type UnmappedDeviceUserDto,
  type UpdateAttendanceDeviceUserBody,
} from '@bos/contracts';
import {
  attendanceDeviceUsers,
  attendanceDevices,
  employees,
  rawAttendanceLogs,
  scoped,
} from '@bos/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, or, sql, type SQL } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { enqueueAttendanceRecalc } from '../employees/attendance-recalc';
import { displayNameOf } from '../employees/employees.rules';
import { EmployeesService } from '../employees/employees.service';
import { AttendanceCaller } from './attendance.caller';
import { dbError } from './devices.service';

const REQUEUE_PAGE_SIZE = 500;
const REQUEUE_CHUNK_SIZE = 1000;

interface MappingRow {
  mapping: typeof attendanceDeviceUsers.$inferSelect;
  employeeNo: string;
  legalName: string;
  preferredName: string | null;
  userId: string | null;
  deviceName: string | null;
}

type UnmappedRow = {
  device_id: string;
  device_name: string;
  device_user_id: string;
  punches: number;
  // tx.execute returns the aggregate timestamps as the driver gives them (a string), not schema-mapped Dates.
  first_punch_at: Date | string;
  last_punch_at: Date | string;
};

function toDeviceUserDto(row: MappingRow): AttendanceDeviceUserDto {
  return {
    id: row.mapping.id,
    deviceId: row.mapping.deviceId,
    deviceUserId: row.mapping.deviceUserId,
    employeeId: row.mapping.employeeId,
    effectiveFrom: row.mapping.effectiveFrom,
    effectiveTo: row.mapping.effectiveTo,
    createdBy: row.mapping.createdBy,
    version: row.mapping.version,
    createdAt: row.mapping.createdAt.toISOString(),
    updatedAt: row.mapping.updatedAt.toISOString(),
    employee: {
      id: row.mapping.employeeId,
      employeeNo: row.employeeNo,
      displayName: displayNameOf(row),
      userId: row.userId,
    },
    deviceName: row.deviceName,
  };
}

@Injectable()
export class AttendanceDeviceUsersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly employees: EmployeesService,
  ) {}

  async list(query: ListAttendanceDeviceUsersQuery): Promise<AttendanceDeviceUserDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const conditions: SQL[] = [];
        if (query.deviceId !== undefined) {
          conditions.push(eq(attendanceDeviceUsers.deviceId, query.deviceId));
        }
        if (query.employeeId !== undefined) {
          conditions.push(eq(attendanceDeviceUsers.employeeId, query.employeeId));
        }
        const extra = conditions.length === 0 ? undefined : and(...conditions);
        const rows = await this.joined(tx, scope, extra).orderBy(
          asc(attendanceDeviceUsers.deviceUserId),
          asc(attendanceDeviceUsers.effectiveFrom),
        );
        return rows.map(toDeviceUserDto);
      },
      READ_ONLY,
    );
  }

  /** Device user ids with punches on days no mapping covers, capped at 500 rows (AC-10 / choice 12). */
  async unmapped(): Promise<UnmappedDeviceUserDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { rows } = await tx.execute<UnmappedRow>(sql`
          SELECT r.device_id,
                 d.name AS device_name,
                 r.device_user_id,
                 count(*)::int AS punches,
                 min(r.punched_at) AS first_punch_at,
                 max(r.punched_at) AS last_punch_at
            FROM app.raw_attendance_logs r
            JOIN app.attendance_devices d
              ON d.tenant_id = r.tenant_id
             AND d.organization_id = r.organization_id
             AND d.id = r.device_id
           WHERE r.tenant_id = ${scope.tenantId}
             AND r.organization_id = ${scope.organizationId}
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
           ORDER BY max(r.punched_at) DESC
           LIMIT 500
        `);
        return rows.map((row) => ({
          deviceId: row.device_id,
          deviceName: row.device_name,
          deviceUserId: row.device_user_id,
          punches: row.punches,
          firstPunchAt: new Date(row.first_punch_at).toISOString(),
          lastPunchAt: new Date(row.last_punch_at).toISOString(),
        }));
      },
      READ_ONLY,
    );
  }

  async create(body: CreateAttendanceDeviceUserBody): Promise<AttendanceDeviceUserDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      if (body.deviceId !== undefined && body.deviceId !== null) {
        const [device] = await tx
          .select({ id: attendanceDevices.id })
          .from(attendanceDevices)
          .where(scoped(scope).where(attendanceDevices, eq(attendanceDevices.id, body.deviceId)));
        if (device === undefined) {
          throw new NotFoundException({ code: 'not_found', message: 'Device not found' });
        }
      }
      await this.employees.getEmployeeRef(tx, scope, body.employeeId);

      let inserted: typeof attendanceDeviceUsers.$inferSelect;
      try {
        const [row] = await tx
          .insert(attendanceDeviceUsers)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            deviceId: body.deviceId ?? null,
            deviceUserId: body.deviceUserId,
            employeeId: body.employeeId,
            effectiveFrom: body.effectiveFrom,
            effectiveTo: body.effectiveTo ?? null,
            createdBy: principal.userId,
          })
          .returning();
        if (row === undefined) throw new Error('no mapping was written');
        inserted = row;
      } catch (error) {
        return dbError(error);
      }

      await this.requeue(tx, scope, inserted, null);
      return this.readOne(tx, scope, inserted.id);
    });
  }

  async update(id: string, body: UpdateAttendanceDeviceUserBody): Promise<AttendanceDeviceUserDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const [before] = await tx
        .select()
        .from(attendanceDeviceUsers)
        .where(scoped(scope).where(attendanceDeviceUsers, eq(attendanceDeviceUsers.id, id)));
      if (before === undefined) {
        throw new NotFoundException({ code: 'not_found', message: 'Mapping not found' });
      }

      const mapping = body.mapping;
      if (mapping.employeeId !== undefined) {
        await this.employees.getEmployeeRef(tx, scope, mapping.employeeId);
      }

      const set: Partial<typeof attendanceDeviceUsers.$inferInsert> = { updatedAt: new Date() };
      if (mapping.employeeId !== undefined) set.employeeId = mapping.employeeId;
      if (mapping.effectiveFrom !== undefined) set.effectiveFrom = mapping.effectiveFrom;
      if (mapping.effectiveTo !== undefined) set.effectiveTo = mapping.effectiveTo ?? null;

      let after: typeof attendanceDeviceUsers.$inferSelect;
      try {
        after = await updateVersioned(tx, attendanceDeviceUsers, id, body.expectedVersion, set);
      } catch (error) {
        return dbError(error);
      }

      await this.requeue(tx, scope, after, before);
      return this.readOne(tx, scope, id);
    });
  }

  private joined(tx: DbTransaction, scope: TxScope, extra?: SQL) {
    return tx
      .select({
        mapping: attendanceDeviceUsers,
        employeeNo: employees.employeeNo,
        legalName: employees.legalName,
        preferredName: employees.preferredName,
        userId: employees.userId,
        deviceName: attendanceDevices.name,
      })
      .from(attendanceDeviceUsers)
      .innerJoin(
        employees,
        and(
          eq(employees.tenantId, attendanceDeviceUsers.tenantId),
          eq(employees.organizationId, attendanceDeviceUsers.organizationId),
          eq(employees.id, attendanceDeviceUsers.employeeId),
        ),
      )
      .leftJoin(
        attendanceDevices,
        and(
          eq(attendanceDevices.tenantId, attendanceDeviceUsers.tenantId),
          eq(attendanceDevices.organizationId, attendanceDeviceUsers.organizationId),
          eq(attendanceDevices.id, attendanceDeviceUsers.deviceId),
        ),
      )
      .where(scoped(scope).where(attendanceDeviceUsers, extra));
  }

  private async readOne(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<AttendanceDeviceUserDto> {
    const [row] = await this.joined(tx, scope, eq(attendanceDeviceUsers.id, id));
    if (row === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Mapping not found' });
    }
    return toDeviceUserDto(row);
  }

  /** Requeues the old and new effective owners for every affected raw device/day pair. */
  private async requeue(
    tx: DbTransaction,
    scope: TxScope,
    after: typeof attendanceDeviceUsers.$inferSelect,
    before: typeof attendanceDeviceUsers.$inferSelect | null,
  ): Promise<void> {
    const from =
      before !== null && before.effectiveFrom < after.effectiveFrom
        ? before.effectiveFrom
        : after.effectiveFrom;
    let to: string | null = after.effectiveTo;
    if (before !== null) {
      if (after.effectiveTo === null || before.effectiveTo === null) to = null;
      else to = after.effectiveTo > before.effectiveTo ? after.effectiveTo : before.effectiveTo;
    }

    const day = sql`(${rawAttendanceLogs.punchedAt} AT TIME ZONE 'Asia/Kathmandu')::date`;
    const range: SQL[] = [sql`${day} >= ${from}::date`];
    if (to !== null) range.push(sql`${day} <= ${to}::date`);
    const conditions: SQL[] = [eq(rawAttendanceLogs.deviceUserId, after.deviceUserId), ...range];
    if (after.deviceId !== null) conditions.push(eq(rawAttendanceLogs.deviceId, after.deviceId));

    const currentMappings = await tx
      .select()
      .from(attendanceDeviceUsers)
      .where(
        scoped(scope).where(
          attendanceDeviceUsers,
          and(
            eq(attendanceDeviceUsers.deviceUserId, after.deviceUserId),
            after.deviceId === null
              ? sql`TRUE`
              : or(
                  eq(attendanceDeviceUsers.deviceId, after.deviceId),
                  sql`${attendanceDeviceUsers.deviceId} IS NULL`,
                ),
          ),
        ),
      );
    const oldMappings = currentMappings.filter((mapping) => mapping.id !== after.id);
    if (before !== null) oldMappings.push(before);

    let cursor: { day: string; deviceId: string } | undefined;
    while (true) {
      const pageConditions = [...conditions];
      if (cursor !== undefined) {
        pageConditions.push(sql`(
          ${day} > ${cursor.day}::date OR
          (${day} = ${cursor.day}::date AND ${rawAttendanceLogs.deviceId} > ${cursor.deviceId}::uuid)
        )`);
      }
      const pairs = await tx
        .select({
          deviceId: rawAttendanceLogs.deviceId,
          workDate: sql<string>`${day}::text`,
        })
        .from(rawAttendanceLogs)
        .where(scoped(scope).where(rawAttendanceLogs, and(...pageConditions)))
        .groupBy(rawAttendanceLogs.deviceId, day)
        .orderBy(asc(day), asc(rawAttendanceLogs.deviceId))
        .limit(REQUEUE_PAGE_SIZE);
      if (pairs.length === 0) break;

      const queued = new Map<string, { employeeId: string; workDate: string }>();
      for (const pair of pairs) {
        const next = effectiveOwner(currentMappings, pair.deviceId, pair.workDate);
        const previous = effectiveOwner(oldMappings, pair.deviceId, pair.workDate);
        for (const employeeId of new Set([previous, next])) {
          if (employeeId !== undefined) {
            queued.set(`${employeeId}|${pair.workDate}`, { employeeId, workDate: pair.workDate });
          }
        }
      }
      const rows = [...queued.values()];
      for (let offset = 0; offset < rows.length; offset += REQUEUE_CHUNK_SIZE) {
        await enqueueAttendanceRecalc(
          tx,
          scope,
          rows.slice(offset, offset + REQUEUE_CHUNK_SIZE),
          'mapping',
        );
      }
      const last = pairs[pairs.length - 1]!;
      cursor = { day: last.workDate, deviceId: last.deviceId };
    }
  }
}

function effectiveOwner(
  mappings: readonly (typeof attendanceDeviceUsers.$inferSelect)[],
  deviceId: string,
  day: string,
): string | undefined {
  const inForce = (mapping: typeof attendanceDeviceUsers.$inferSelect) =>
    mapping.effectiveFrom <= day && (mapping.effectiveTo === null || mapping.effectiveTo >= day);
  return (
    mappings.find((mapping) => mapping.deviceId === deviceId && inForce(mapping))?.employeeId ??
    mappings.find((mapping) => mapping.deviceId === null && inForce(mapping))?.employeeId
  );
}
