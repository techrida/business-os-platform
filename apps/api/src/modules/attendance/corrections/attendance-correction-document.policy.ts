import { attendanceCorrections } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../../platform/authz/can';
import { loadRecordReaders } from '../../../platform/authz/record-reach';
import { DB, type Db } from '../../../platform/db/db.module';
import {
  READ_ONLY,
  requestTx,
  withTx,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { employeeResource } from '../../employees/employees.rules';
import { AttendanceCorrectionsService } from './corrections.service';
import { ATTENDANCE_CORRECTION_OWNER_TYPE, CORRECTION_EDITABLE } from './corrections.rules';

export { ATTENDANCE_CORRECTION_OWNER_TYPE };
export const ATTENDANCE_EVIDENCE_MIME: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];

@Injectable()
export class AttendanceCorrectionOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = ATTENDANCE_CORRECTION_OWNER_TYPE;
  readonly uploadPermission = 'attendance.correct';
  readonly readPermission = 'attendance.read';
  readonly allowedMime = ATTENDANCE_EVIDENCE_MIME;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly corrections: AttendanceCorrectionsService,
  ) {}

  private run<T>(
    scope: TxScope,
    tx: DbTransaction | undefined,
    fn: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    return tx ? fn(tx) : withTx(this.db, scope, requestTx().actor, fn, READ_ONLY);
  }

  resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    return this.run(scope, undefined, async (tx) => {
      const head = await this.corrections.loadHead(tx, scope, ownerId, null);
      if (head === null) return null;
      const readers = await loadRecordReaders(tx, scope, attendanceCorrections, ownerId);
      return employeeResource(
        {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          userId: head.employeeUserId,
        },
        readers,
      );
    });
  }

  canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    return this.run(scope, tx, async (inner) => {
      const head = await this.corrections.loadHead(inner, scope, ownerId, tx ? 'share' : null);
      if (head === null) return false;
      return CORRECTION_EDITABLE.includes(head.row.status);
    });
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
