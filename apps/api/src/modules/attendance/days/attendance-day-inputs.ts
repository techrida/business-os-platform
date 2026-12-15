import {
  attendanceCheckins,
  attendanceDeviceUsers,
  attendanceDevices,
  rawAttendanceLogs,
  scoped,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, lt } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { checkinLabel, employeeOfPunch } from './attendance-days.rules';

export interface AttendancePunchRow {
  source: 'device_punch' | 'web_checkin' | 'correction';
  id: string;
  at: string;
  direction: 'in' | 'out' | null;
  label: string;
  photoMissing: boolean;
}

export interface AttendancePunchSource {
  key: string;
  punchesFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    from: Date,
    to: Date,
  ): Promise<AttendancePunchRow[]>;
}

@Injectable()
export class AttendanceDayInputsService {
  private readonly sources = new Map<string, AttendancePunchSource>();

  registerPunchSource(source: AttendancePunchSource): void {
    if (this.sources.has(source.key))
      throw new Error(`attendance punch source already registered: ${source.key}`);
    this.sources.set(source.key, source);
  }

  async punchesFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    from: Date,
    to: Date,
  ): Promise<AttendancePunchRow[]> {
    const rows = await Promise.all(
      [...this.sources.values()]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((source) => source.punchesFor(tx, scope, employeeId, from, to)),
    );
    return rows.flat().sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  }
}

export function devicePunchSource(): AttendancePunchSource {
  return {
    key: 'device_punch',
    async punchesFor(tx, scope, employeeId, from, to) {
      const mine = await tx
        .select({ deviceUserId: attendanceDeviceUsers.deviceUserId })
        .from(attendanceDeviceUsers)
        .where(
          scoped(scope).where(
            attendanceDeviceUsers,
            eq(attendanceDeviceUsers.employeeId, employeeId),
          ),
        );
      if (mine.length === 0) return [];
      const ids = [...new Set(mine.map((row) => row.deviceUserId))];
      const mappings = await tx
        .select({
          deviceId: attendanceDeviceUsers.deviceId,
          deviceUserId: attendanceDeviceUsers.deviceUserId,
          employeeId: attendanceDeviceUsers.employeeId,
          effectiveFrom: attendanceDeviceUsers.effectiveFrom,
          effectiveTo: attendanceDeviceUsers.effectiveTo,
        })
        .from(attendanceDeviceUsers)
        .where(
          scoped(scope).where(
            attendanceDeviceUsers,
            inArray(attendanceDeviceUsers.deviceUserId, ids),
          ),
        );
      const logs = await tx
        .select({
          id: rawAttendanceLogs.id,
          deviceId: rawAttendanceLogs.deviceId,
          deviceUserId: rawAttendanceLogs.deviceUserId,
          punchedAt: rawAttendanceLogs.punchedAt,
          punchType: rawAttendanceLogs.punchType,
          deviceName: attendanceDevices.name,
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
            and(
              inArray(rawAttendanceLogs.deviceUserId, ids),
              gte(rawAttendanceLogs.punchedAt, from),
              lt(rawAttendanceLogs.punchedAt, to),
            ),
          ),
        );
      return logs
        .filter(
          (row) =>
            employeeOfPunch(
              {
                deviceId: row.deviceId,
                deviceUserId: row.deviceUserId,
                day: kathmanduDateString(row.punchedAt),
              },
              mappings,
            ) === employeeId,
        )
        .map((row) => ({
          source: 'device_punch' as const,
          id: row.id,
          at: row.punchedAt.toISOString(),
          direction: null,
          label: `Device ${row.deviceName}`,
          photoMissing: false,
        }));
    },
  };
}

export function webCheckinSource(): AttendancePunchSource {
  return {
    key: 'web_checkin',
    async punchesFor(tx, scope, employeeId, from, to) {
      const rows = await tx
        .select({
          id: attendanceCheckins.id,
          direction: attendanceCheckins.direction,
          serverTime: attendanceCheckins.serverTime,
          workMode: attendanceCheckins.workMode,
          locationStatus: attendanceCheckins.locationStatus,
          photoStatus: attendanceCheckins.photoStatus,
        })
        .from(attendanceCheckins)
        .where(
          scoped(scope).where(
            attendanceCheckins,
            and(
              eq(attendanceCheckins.employeeId, employeeId),
              gte(attendanceCheckins.serverTime, from),
              lt(attendanceCheckins.serverTime, to),
            ),
          ),
        );
      return rows.map((row) => ({
        source: 'web_checkin' as const,
        id: row.id,
        at: row.serverTime.toISOString(),
        direction: row.direction,
        label: checkinLabel(row),
        photoMissing: row.photoStatus === 'missing' || row.photoStatus === 'infected',
      }));
    },
  };
}
