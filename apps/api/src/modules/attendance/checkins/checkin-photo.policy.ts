import { IMAGE_MAX_BYTES, IMAGE_MIME } from '@bos/contracts';
import { attendanceCheckins } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

export const ATTENDANCE_CHECKIN_OWNER_TYPE = 'attendance_checkin';

@Injectable()
export class CheckinPhotoOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = ATTENDANCE_CHECKIN_OWNER_TYPE;
  readonly uploadPermission = 'attendance.checkin' as const;
  readonly readPermission = 'attendance.location.read' as const;
  readonly allowedMime = IMAGE_MIME;
  readonly maxBytes = IMAGE_MAX_BYTES;

  constructor(@Inject(DB) private readonly db: Db) {}

  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    void attendanceCheckins;
    throw new Error('not implemented');
  }

  canAttach(
    _scope: TxScope,
    _ownerId: string,
    _tx?: DbTransaction,
    _documentId?: string,
  ): Promise<boolean> {
    throw new Error('not implemented');
  }
}
