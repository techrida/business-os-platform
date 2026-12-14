import type { AcceptConsentBody, AttendanceConsentStateDto } from '@bos/contracts';
import { attendanceConsents, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { readSetting } from '../../../platform/settings/settings.service';
import { AttendanceCaller } from '../attendance.caller';
import { EmployeesService } from '../../employees/employees.service';
import { consentTextSha256 } from './checkins.rules';

export interface ConsentText {
  text: string;
  version: number;
  sha256: string;
}

@Injectable()
export class AttendanceConsentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly employees: EmployeesService,
  ) {}

  async state(): Promise<AttendanceConsentStateDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.stateIn(tx, scope, principal.userId),
      READ_ONLY,
    );
  }

  async accept(body: AcceptConsentBody): Promise<AttendanceConsentStateDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const text = await this.currentText(tx, scope);
      if (text === null) {
        throw new ConflictException({
          code: 'checkin_disabled',
          message: 'Web check-in is not set up. Ask HR to add the consent text.',
        });
      }
      if (body.consentVersion !== text.version || body.textSha256 !== text.sha256) {
        throw new ConflictException({
          code: 'consent_text_changed',
          message: 'The check-in terms changed. Read them again.',
        });
      }

      const employee = await this.employees.requireEmployeeForUser(tx, scope, principal.userId);
      await this.employees.lockEmployee(tx, scope, employee.id);
      const s = scoped(scope);
      const [live] = await tx
        .select()
        .from(attendanceConsents)
        .where(
          s.where(
            attendanceConsents,
            and(
              eq(attendanceConsents.employeeId, employee.id),
              isNull(attendanceConsents.withdrawnAt),
            ),
          ),
        )
        .limit(1);
      if (live?.consentVersion === text.version) {
        return await this.stateIn(tx, scope, principal.userId);
      }
      if (live !== undefined) {
        await tx
          .update(attendanceConsents)
          .set({ withdrawnAt: new Date() })
          .where(s.where(attendanceConsents, eq(attendanceConsents.id, live.id)));
      }
      await tx.insert(attendanceConsents).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId: employee.id,
        consentVersion: text.version,
        textSha256: text.sha256,
      });
      return await this.stateIn(tx, scope, principal.userId);
    });
  }

  async withdraw(): Promise<AttendanceConsentStateDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const employee = await this.employees.requireEmployeeForUser(tx, scope, principal.userId);
      await this.employees.lockEmployee(tx, scope, employee.id);
      await tx
        .update(attendanceConsents)
        .set({ withdrawnAt: new Date() })
        .where(
          scoped(scope).where(
            attendanceConsents,
            and(
              eq(attendanceConsents.employeeId, employee.id),
              isNull(attendanceConsents.withdrawnAt),
            ),
          ),
        );
      return await this.stateIn(tx, scope, principal.userId);
    });
  }

  async currentText(tx: DbTransaction, scope: TxScope): Promise<ConsentText | null> {
    const { value, version } = await readSetting(tx, scope, 'people.attendance.consent_text');
    if (value.trim() === '' || version === null) return null;
    return { text: value, version, sha256: consentTextSha256(value) };
  }

  async liveConsent(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    version: number,
  ): Promise<typeof attendanceConsents.$inferSelect | null> {
    const [row] = await tx
      .select()
      .from(attendanceConsents)
      .where(
        scoped(scope).where(
          attendanceConsents,
          and(
            eq(attendanceConsents.employeeId, employeeId),
            eq(attendanceConsents.consentVersion, version),
            isNull(attendanceConsents.withdrawnAt),
          ),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async stateIn(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
  ): Promise<AttendanceConsentStateDto> {
    const text = await this.currentText(tx, scope);
    if (text === null) {
      return {
        enabled: false,
        consentVersion: null,
        text: null,
        textSha256: null,
        accepted: false,
        acceptedAt: null,
      };
    }
    const employee = await this.employees.employeeForUser(tx, scope, userId);
    const live = employee ? await this.liveConsent(tx, scope, employee.id, text.version) : null;
    return {
      enabled: true,
      consentVersion: text.version,
      text: text.text,
      textSha256: text.sha256,
      accepted: live !== null,
      acceptedAt: live?.acceptedAt.toISOString() ?? null,
    };
  }
}
