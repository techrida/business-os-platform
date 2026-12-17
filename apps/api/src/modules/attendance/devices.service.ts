// Attendance devices of the acting entity (P7 unit H17): list, register and edit. Every read and write runs inside
// withTx; a serial number is unique per tenant (not per entity), so the same device cannot be registered twice.
import {
  type AttendanceDeviceDto,
  type CreateAttendanceDeviceBody,
  type UpdateAttendanceDeviceBody,
} from '@bos/contracts';
import { attendanceDevices, attendanceImportBatches, rawAttendanceLogs, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { pgError } from '../invoices/invoice-support';
import { AttendanceCaller } from './attendance.caller';

/**
 * The two database refusals a device or mapping write can meet (section 8f of the unit spec). Anything else is a
 * coding error and surfaces as a 500.
 */
export function dbError(error: unknown): never {
  const e = pgError(error);
  if (e?.code === '23505' && e.constraint === 'attendance_devices_tenant_serial_no_unique') {
    throw new ConflictException({
      code: 'device_serial_taken',
      message: 'A device with this serial number is already registered.',
    });
  }
  if (e?.code === '23P01' && e.constraint === 'attendance_device_users_no_overlap') {
    throw new ConflictException({
      code: 'assignment_overlap',
      message: 'This device user id is already mapped for some of these dates.',
    });
  }
  throw error;
}

export function toDeviceDto(row: typeof attendanceDevices.$inferSelect): AttendanceDeviceDto {
  return {
    id: row.id,
    name: row.name,
    serialNo: row.serialNo,
    model: row.model,
    location: row.location,
    transport: row.transport,
    status: row.status,
    lastImportAt: row.lastImportAt?.toISOString() ?? null,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class AttendanceDevicesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
  ) {}

  async list(): Promise<AttendanceDeviceDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(attendanceDevices)
          .where(scoped(scope).where(attendanceDevices))
          .orderBy(asc(attendanceDevices.status), sql`lower(${attendanceDevices.name})`);
        return rows.map(toDeviceDto);
      },
      READ_ONLY,
    );
  }

  async create(body: CreateAttendanceDeviceBody): Promise<AttendanceDeviceDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      try {
        const [row] = await tx
          .insert(attendanceDevices)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            name: body.name,
            serialNo: body.serialNo,
            model: body.model ?? null,
            location: body.location ?? null,
            transport: body.transport,
            createdBy: principal.userId,
          })
          .returning();
        if (row === undefined) throw new Error('no device was written');
        return toDeviceDto(row);
      } catch (error) {
        return dbError(error);
      }
    });
  }

  async update(id: string, body: UpdateAttendanceDeviceBody): Promise<AttendanceDeviceDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      // The tenant-scoped lookup answers 404 before the optimistic version is touched (R-78 / section 8f).
      const [existing] = await tx
        .select({ id: attendanceDevices.id, serialNo: attendanceDevices.serialNo })
        .from(attendanceDevices)
        .where(scoped(scope).where(attendanceDevices, eq(attendanceDevices.id, id)));
      if (existing === undefined) {
        throw new NotFoundException({ code: 'not_found', message: 'Device not found' });
      }

      const device = body.device;
      if (device.serialNo !== undefined && device.serialNo !== existing.serialNo) {
        const [retainedPunch] = await tx
          .select({ id: rawAttendanceLogs.id })
          .from(rawAttendanceLogs)
          .where(scoped(scope).where(rawAttendanceLogs, eq(rawAttendanceLogs.deviceId, id)))
          .limit(1);
        const [preview] = await tx
          .select({ id: attendanceImportBatches.id })
          .from(attendanceImportBatches)
          .where(
            scoped(scope).where(
              attendanceImportBatches,
              and(
                eq(attendanceImportBatches.deviceId, id),
                eq(attendanceImportBatches.status, 'previewed'),
              ),
            ),
          )
          .limit(1);
        if (retainedPunch !== undefined || preview !== undefined) {
          throw new ConflictException({
            code: 'conflict',
            message: 'A device serial cannot change after an import has used it.',
          });
        }
      }

      const set: Partial<typeof attendanceDevices.$inferInsert> = { updatedAt: new Date() };
      if (device.name !== undefined) set.name = device.name;
      if (device.serialNo !== undefined) set.serialNo = device.serialNo;
      if (device.model !== undefined) set.model = device.model ?? null;
      if (device.location !== undefined) set.location = device.location ?? null;
      if (device.status !== undefined) set.status = device.status;

      try {
        return toDeviceDto(
          await updateVersioned(tx, attendanceDevices, id, body.expectedVersion, set),
        );
      } catch (error) {
        return dbError(error);
      }
    });
  }
}
