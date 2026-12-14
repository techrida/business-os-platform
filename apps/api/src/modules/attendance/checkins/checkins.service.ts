import type {
  AttachCheckinPhotoBody,
  AttendanceCheckinDto,
  AttendanceTodayDto,
  CheckinPolicy,
  CreateCheckinBody,
} from '@bos/contracts';
import { attendanceCheckins, documentVersions, documents, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';

import { can, type Principal, type ResourceRef } from '../../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { readSetting } from '../../../platform/settings/settings.service';
import { withIdempotency } from '../../../platform/db/idempotency';
import { RetentionService } from '../../people-retention/retention.service';
import { EmployeesService } from '../../employees/employees.service';
import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import { kathmanduDay } from '../../invoices/invoice-support';
import { AttendanceCaller } from '../attendance.caller';
import { ATTENDANCE_CLOCK, type AttendanceClock, systemClock } from '../attendance.clock';
import { AttendanceConsentService } from './consent.service';
import {
  photoStatusFromVersion,
  resolveLocation,
  checkDirection,
  todayState,
} from './checkins.rules';
import { ATTENDANCE_CHECKIN_OWNER_TYPE } from './checkin-photo.policy';

export interface CollectionState {
  policy: CheckinPolicy;
  collectsPhoto: boolean;
  collectsLocation: boolean;
}

@Injectable()
export class AttendanceCheckinsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly employees: EmployeesService,
    private readonly consent: AttendanceConsentService,
    private readonly retention: RetentionService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: AttendanceClock = systemClock,
  ) {}

  async create(body: CreateCheckinBody, idempotencyKey: string): Promise<AttendanceCheckinDto> {
    const { scope, actor, principal } = this.caller.current();
    const result = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await withIdempotency(
          tx,
          { command: 'attendance.checkin.create', key: idempotencyKey, body },
          async (inner) => ({
            status: 201,
            response: await this.createOnce(inner, scope, principal, body),
          }),
        ),
    );
    return result.response;
  }

  private async createOnce(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    body: CreateCheckinBody,
  ): Promise<AttendanceCheckinDto> {
    const currentText = await this.consent.currentText(tx, scope);
    if (currentText === null) {
      throw new ConflictException({
        code: 'checkin_disabled',
        message: 'Web check-in is not set up. Ask HR to add the consent text.',
      });
    }
    const employee = await this.employees.requireEmployeeForUser(tx, scope, principal.userId);
    await this.employees.lockEmployee(tx, scope, employee.id);
    const live = await this.consent.liveConsent(tx, scope, employee.id, currentText.version);
    if (live === null) {
      throw new ConflictException({
        code: 'consent_required',
        message: 'Agree to the check-in terms first.',
      });
    }

    const now = this.clock();
    const workDate = kathmanduDay(now);
    const last = await this.lastToday(tx, scope, employee.id, workDate);
    const direction = checkDirection(last?.direction ?? null, body.direction);
    if (direction !== 'ok') {
      throw new ConflictException({
        code: direction,
        message:
          direction === 'already_checked_in'
            ? 'You are already checked in.'
            : 'You have not checked in today.',
      });
    }
    const { policy, collectsPhoto, collectsLocation } = await this.collection(tx, scope);
    const location = resolveLocation(body.location, collectsLocation, policy.locationRequired);
    if (location === 'location_required') {
      throw new ConflictException({
        code: 'location_required',
        message: 'Location is required to check in. Allow it in the browser and try again.',
      });
    }
    const [row] = await tx
      .insert(attendanceCheckins)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId: employee.id,
        direction: body.direction,
        serverTime: now,
        workDate,
        clientTime: new Date(body.clientTime),
        latitude: location.latitude?.toFixed(6) ?? null,
        longitude: location.longitude?.toFixed(6) ?? null,
        accuracyM: location.accuracyM?.toFixed(2) ?? null,
        locationStatus: location.status,
        photoStatus: collectsPhoto ? 'pending' : 'not_collected',
        workMode: body.workMode,
        consentId: live.id,
        note: body.note ?? null,
      })
      .returning();
    if (row === undefined) throw new Error('attendance check-in insert returned no row');
    await enqueueAttendanceRecalc(tx, scope, [{ employeeId: employee.id, workDate }], 'checkin');
    return toCheckinDto(row, true);
  }

  async today(): Promise<AttendanceTodayDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const consentState = await this.consent.stateIn(tx, scope, principal.userId);
        const employee = await this.employees.requireEmployeeForUser(tx, scope, principal.userId);
        const workDate = kathmanduDay(this.clock());
        const last = await this.lastToday(tx, scope, employee.id, workDate);
        const { policy, collectsPhoto, collectsLocation } = await this.collection(tx, scope);
        return {
          workDate,
          state: todayState(last?.direction ?? null),
          lastCheckin: last ? toCheckinDto(last, true) : null,
          consent: consentState,
          policy,
          collectsPhoto,
          collectsLocation,
        };
      },
      READ_ONLY,
    );
  }

  async attachPhoto(id: string, body: AttachCheckinPhotoBody): Promise<AttendanceCheckinDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const employee = await this.employees.requireEmployeeForUser(tx, scope, principal.userId);
      const [row] = await tx
        .select()
        .from(attendanceCheckins)
        .where(
          scoped(scope).where(
            attendanceCheckins,
            and(eq(attendanceCheckins.id, id), eq(attendanceCheckins.employeeId, employee.id)),
          ),
        )
        .for('update')
        .limit(1);
      if (row === undefined)
        throw new NotFoundException({ code: 'not_found', message: 'Check-in not found' });
      if (
        row.photoStatus === 'not_collected' ||
        !(await this.retention.isSet(tx, scope, 'checkin_photo'))
      ) {
        throw new ConflictException({
          code: 'photo_not_collected',
          message: 'Photos are not collected for check-ins.',
        });
      }
      if (
        row.photoStatus !== 'pending' ||
        (row.photoDocumentId !== null && row.photoDocumentId !== body.documentId)
      ) {
        throw new ConflictException({
          code: 'conflict',
          message: 'This check-in already has a photo.',
        });
      }
      const [document] = await tx
        .select({ id: documents.id, removedAt: documents.removedAt })
        .from(documents)
        .where(
          scoped(scope).where(
            documents,
            and(
              eq(documents.id, body.documentId),
              eq(documents.ownerType, ATTENDANCE_CHECKIN_OWNER_TYPE),
              eq(documents.ownerId, id),
            ),
          ),
        )
        .limit(1);
      if (document === undefined || document.removedAt !== null) {
        throw new NotFoundException({ code: 'not_found', message: 'Photo not found' });
      }
      const [version] = await tx
        .select({ status: documentVersions.status })
        .from(documentVersions)
        .where(scoped(scope).where(documentVersions, eq(documentVersions.documentId, document.id)))
        .orderBy(desc(documentVersions.version))
        .limit(1);
      const status = photoStatusFromVersion(version ?? null, false, false);
      const [updated] = await tx
        .update(attendanceCheckins)
        .set({ photoDocumentId: body.documentId, photoStatus: status, updatedAt: new Date() })
        .where(scoped(scope).where(attendanceCheckins, eq(attendanceCheckins.id, id)))
        .returning();
      if (updated === undefined)
        throw new NotFoundException({ code: 'not_found', message: 'Check-in not found' });
      return toCheckinDto(updated, true);
    });
  }

  async collection(tx: DbTransaction, scope: TxScope): Promise<CollectionState> {
    const { value: policy } = await readSetting(tx, scope, 'people.attendance.checkin_policy');
    const collectsPhoto = await this.retention.isSet(tx, scope, 'checkin_photo');
    const collectsLocation = await this.retention.isSet(tx, scope, 'checkin_location');
    return {
      policy,
      collectsPhoto: collectsPhoto && policy.photoRequired,
      collectsLocation,
    };
  }

  async lastToday(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    workDate: string,
  ): Promise<typeof attendanceCheckins.$inferSelect | null> {
    const [row] = await tx
      .select()
      .from(attendanceCheckins)
      .where(
        scoped(scope).where(
          attendanceCheckins,
          and(
            eq(attendanceCheckins.employeeId, employeeId),
            eq(attendanceCheckins.workDate, workDate),
          ),
        ),
      )
      .orderBy(desc(attendanceCheckins.serverTime), desc(attendanceCheckins.id))
      .limit(1);
    return row ?? null;
  }
}

export function canSeeCheckinPrivate(principal: Principal | undefined, ref: ResourceRef): boolean {
  return principal !== undefined && can(principal, 'attendance.location.read', ref).allowed;
}

export function toCheckinDto(
  row: typeof attendanceCheckins.$inferSelect,
  showPrivate: boolean,
): AttendanceCheckinDto {
  const dto: AttendanceCheckinDto = {
    id: row.id,
    employeeId: row.employeeId,
    direction: row.direction,
    serverTime: row.serverTime.toISOString(),
    workDate: row.workDate,
    workMode: row.workMode,
    locationStatus: row.locationStatus,
    photoStatus: row.photoStatus,
    note: row.note,
  };
  if (showPrivate) {
    dto.latitude = row.latitude === null ? null : Number(row.latitude);
    dto.longitude = row.longitude === null ? null : Number(row.longitude);
    dto.accuracyM = row.accuracyM === null ? null : Number(row.accuracyM);
    dto.photoDocumentId = row.photoDocumentId;
  }
  return dto;
}
