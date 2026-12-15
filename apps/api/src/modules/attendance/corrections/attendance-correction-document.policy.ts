import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { AttendanceCorrectionsService } from './corrections.service';

export const ATTENDANCE_CORRECTION_OWNER_TYPE = 'attendance_correction';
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

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    void scope;
    void ownerId;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    void scope;
    void ownerId;
    void tx;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
