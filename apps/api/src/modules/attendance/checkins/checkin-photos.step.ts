import { attendanceCheckins, documentVersions, documents, employees, scoped } from '@bos/db';
import { and, desc, eq } from 'drizzle-orm';

import type { NotifyService } from '../../../platform/notify/notify.service';
import type { PeopleDailyStep } from '../../employees/people-daily.service';
import { photoStatusFromVersion } from './checkins.rules';

export const CHECKIN_PHOTOS_STEP_KEY = 'attendance.checkin_photos';
export const CHECKIN_PHOTOS_STEP_ORDER = 40;

export function checkinPhotosStep(notify: NotifyService): PeopleDailyStep {
  return {
    key: CHECKIN_PHOTOS_STEP_KEY,
    order: CHECKIN_PHOTOS_STEP_ORDER,
    async run(tx, scope, day): Promise<number> {
      const rows = await tx
        .select({
          id: attendanceCheckins.id,
          workDate: attendanceCheckins.workDate,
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
        .where(
          scoped(scope).where(attendanceCheckins, eq(attendanceCheckins.photoStatus, 'pending')),
        )
        .orderBy(attendanceCheckins.id)
        .limit(1000);

      let changed = 0;
      for (const row of rows) {
        const overdue = row.workDate < day;
        let removed = false;
        let version: { status: (typeof documentVersions.$inferSelect)['status'] } | null = null;
        if (row.photoDocumentId !== null) {
          const [document] = await tx
            .select({ removedAt: documents.removedAt })
            .from(documents)
            .where(scoped(scope).where(documents, eq(documents.id, row.photoDocumentId)))
            .limit(1);
          removed = document?.removedAt != null;
          const [latest] = await tx
            .select({ status: documentVersions.status })
            .from(documentVersions)
            .where(
              scoped(scope).where(
                documentVersions,
                eq(documentVersions.documentId, row.photoDocumentId),
              ),
            )
            .orderBy(desc(documentVersions.version))
            .limit(1);
          version = latest ?? null;
        }
        const next = photoStatusFromVersion(version, removed, overdue);
        if (next === 'pending') continue;
        await tx
          .update(attendanceCheckins)
          .set({ photoStatus: next, updatedAt: new Date() })
          .where(scoped(scope).where(attendanceCheckins, eq(attendanceCheckins.id, row.id)));
        changed += 1;
        if ((next === 'missing' || next === 'infected') && row.userId !== null) {
          await notify.notifyUser(tx, {
            userId: row.userId,
            title: 'Check-in photo missing',
            body: `The photo of your check-in on ${row.workDate} did not arrive or could not be used.`,
            link: '/attendance/check-in',
            email: {
              template: 'people.checkin.photo_missing',
              vars: { linkPath: '/attendance/check-in' },
            },
            dedupeKey: `people.checkin.photo_missing:${row.id}`,
          });
        }
      }
      return changed;
    },
  };
}
