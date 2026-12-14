import { IMAGE_MAX_BYTES, IMAGE_MIME } from '@bos/contracts';
import { and, eq } from 'drizzle-orm';
import { attendanceCheckins, employees, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx, type TxScope } from '../../../platform/db/tx';
import { currentPrincipal } from '../../../platform/tenancy/request-context';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { canSeeCheckinPrivate } from './checkins.service';

export const ATTENDANCE_CHECKIN_OWNER_TYPE = 'attendance_checkin';

@Injectable()
export class CheckinPhotoOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = ATTENDANCE_CHECKIN_OWNER_TYPE;
  readonly uploadPermission = 'attendance.checkin' as const;
  readonly readPermission = 'attendance.location.read' as const;
  readonly allowedMime = IMAGE_MIME;
  readonly maxBytes = IMAGE_MAX_BYTES;

  constructor(@Inject(DB) private readonly db: Db) {}

  private async head(
    scope: TxScope,
    ownerId: string,
    tx?: DbTransaction,
  ): Promise<{
    photoStatus: string;
    photoDocumentId: string | null;
    userId: string | null;
  } | null> {
    const load = async (q: DbTransaction) => {
      const [row] = await q
        .select({
          photoStatus: attendanceCheckins.photoStatus,
          photoDocumentId: attendanceCheckins.photoDocumentId,
          userId: employees.userId,
        })
        .from(attendanceCheckins)
        .innerJoin(
          employees,
          and(
            eq(attendanceCheckins.tenantId, employees.tenantId),
            eq(attendanceCheckins.organizationId, employees.organizationId),
            eq(attendanceCheckins.employeeId, employees.id),
          ),
        )
        .where(scoped(scope).where(attendanceCheckins, eq(attendanceCheckins.id, ownerId)))
        .limit(1);
      return row ?? null;
    };
    if (tx !== undefined) return await load(tx);
    const { actor } = requestTx();
    return withTx(this.db, scope, actor, async (inner) => await load(inner), READ_ONLY);
  }

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const row = await this.head(scope, ownerId);
    if (row === null) return null;
    const ref = {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ...(row.userId === null ? {} : { ownerUserId: row.userId }),
    };
    const principal = currentPrincipal();
    if (principal !== undefined && !canSeeCheckinPrivate(principal, ref)) return null;
    return ref;
  }

  async canAttach(
    scope: TxScope,
    ownerId: string,
    tx?: DbTransaction,
    documentId?: string,
  ): Promise<boolean> {
    const row = await this.head(scope, ownerId, tx);
    return (
      row !== null &&
      row.photoStatus === 'pending' &&
      (row.photoDocumentId === null || row.photoDocumentId === documentId)
    );
  }
}
