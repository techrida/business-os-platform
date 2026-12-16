import { attendanceCheckins, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNotNull, lt, ne } from 'drizzle-orm';

import { DocumentsService } from '../../../platform/documents/documents.service';
import type { DbTransaction } from '../../../platform/db/tx';
import type { TxScope } from '../../../platform/db/tx';
import type { RetentionHandler } from '../../people-retention/retention.ports';

@Injectable()
export class CheckinPhotoRetentionHandler implements RetentionHandler {
  readonly key = 'attendance.checkin_photo';
  readonly dataClass = 'checkin_photo' as const;

  constructor(private readonly documents: DocumentsService) {}

  async purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    const rows = await tx
      .select({ id: attendanceCheckins.id, photoDocumentId: attendanceCheckins.photoDocumentId })
      .from(attendanceCheckins)
      .where(
        scoped(scope).where(
          attendanceCheckins,
          and(
            isNotNull(attendanceCheckins.photoDocumentId),
            ne(attendanceCheckins.photoStatus, 'purged'),
            lt(attendanceCheckins.workDate, cutOff),
          ),
        ),
      )
      .orderBy(asc(attendanceCheckins.id))
      .for('update');
    for (const row of rows) {
      if (row.photoDocumentId === null) continue;
      await this.documents.purgeBytes(tx, scope, row.photoDocumentId);
      await tx
        .update(attendanceCheckins)
        .set({ photoStatus: 'purged', updatedAt: new Date() })
        .where(scoped(scope).where(attendanceCheckins, eq(attendanceCheckins.id, row.id)));
    }
    return rows.length;
  }
}

@Injectable()
export class CheckinLocationRetentionHandler implements RetentionHandler {
  readonly key = 'attendance.checkin_location';
  readonly dataClass = 'checkin_location' as const;

  async purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    const rows = await tx
      .update(attendanceCheckins)
      .set({
        latitude: null,
        longitude: null,
        accuracyM: null,
        locationStatus: 'purged',
        updatedAt: new Date(),
      })
      .where(
        scoped(scope).where(
          attendanceCheckins,
          and(
            eq(attendanceCheckins.locationStatus, 'captured'),
            lt(attendanceCheckins.workDate, cutOff),
          ),
        ),
      )
      .returning({ id: attendanceCheckins.id });
    return rows.length;
  }
}
