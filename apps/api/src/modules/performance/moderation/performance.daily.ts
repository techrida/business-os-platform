import { employees, performanceCycles, performanceReviews, scoped } from '@bos/db';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import { NotifyService } from '../../../platform/notify/notify.service';
import { readSetting } from '../../../platform/settings/settings.service';
import type { PeopleDailyStep } from '../../employees/people-daily.service';
import { WRITING_PHASES } from '../reviews/review-rules';
import { PerformanceFinaliseService } from './review-finalise.service';

export const PERFORMANCE_REMINDER_DAYS = 3;
export const PERFORMANCE_DAILY_BATCH = 200;

export function performanceReminderStep(notify: NotifyService): PeopleDailyStep {
  return {
    key: 'performance.reminders',
    order: 90,
    async run(tx, scope, day) {
      const due = sql`(${day}::date + ${PERFORMANCE_REMINDER_DAYS}::integer)`;
      const r = performanceReviews;
      const c = performanceCycles;
      const selfRows = await tx
        .select({ id: r.id, userId: employees.userId, due: c.selfDue })
        .from(r)
        .innerJoin(
          c,
          and(
            eq(c.tenantId, r.tenantId),
            eq(c.organizationId, r.organizationId),
            eq(c.id, r.cycleId),
          ),
        )
        .innerJoin(
          employees,
          and(
            eq(employees.tenantId, r.tenantId),
            eq(employees.organizationId, r.organizationId),
            eq(employees.id, r.employeeId),
          ),
        )
        .where(
          scoped(scope).where(
            r,
            and(
              eq(r.status, 'not_started'),
              eq(c.status, 'self_review'),
              sql`${c.selfDue} = ${due}`,
              isNotNull(employees.userId),
            ),
          ),
        )
        .orderBy(asc(r.id))
        .limit(PERFORMANCE_DAILY_BATCH);
      for (const row of selfRows) {
        const linkPath = `/performance/reviews/${row.id}`;
        await notify.notifyUser(tx, {
          userId: row.userId!,
          title: 'Self-review due soon',
          body: `Your self-review is due on ${row.due}.`,
          link: linkPath,
          email: { template: 'people.review.reminder', vars: { linkPath } },
          dedupeKey: `people.review.reminder:self:${row.id}`,
        });
      }
      const managerRows = await tx
        .select({ id: r.id, userId: employees.userId, due: c.managerDue })
        .from(r)
        .innerJoin(
          c,
          and(
            eq(c.tenantId, r.tenantId),
            eq(c.organizationId, r.organizationId),
            eq(c.id, r.cycleId),
          ),
        )
        .innerJoin(
          employees,
          and(
            eq(employees.tenantId, r.tenantId),
            eq(employees.organizationId, r.organizationId),
            eq(employees.id, r.managerEmployeeId),
          ),
        )
        .where(
          scoped(scope).where(
            r,
            and(
              inArray(r.status, ['not_started', 'self_submitted']),
              inArray(c.status, WRITING_PHASES),
              sql`${c.managerDue} = ${due}`,
              isNotNull(employees.userId),
            ),
          ),
        )
        .orderBy(asc(r.id))
        .limit(PERFORMANCE_DAILY_BATCH);
      for (const row of managerRows) {
        const linkPath = `/performance/reviews/${row.id}`;
        await notify.notifyUser(tx, {
          userId: row.userId!,
          title: 'Manager evaluation due soon',
          body: `A manager evaluation you write is due on ${row.due}.`,
          link: linkPath,
          email: { template: 'people.review.reminder', vars: { linkPath } },
          dedupeKey: `people.review.reminder:manager:${row.id}`,
        });
      }
      return selfRows.length + managerRows.length;
    },
  };
}

export function performanceAutoFinaliseStep(finalise: PerformanceFinaliseService): PeopleDailyStep {
  return {
    key: 'performance.auto_finalise',
    order: 100,
    async run(tx, scope, day) {
      const { value: days } = await readSetting(tx, scope, 'people.performance.auto_finalise_days');
      if (days === null) return 0;
      const r = performanceReviews;
      const rows = await tx
        .select({ id: r.id })
        .from(r)
        .where(
          scoped(scope).where(
            r,
            and(
              eq(r.status, 'released'),
              sql`(${r.releasedAt} AT TIME ZONE 'Asia/Kathmandu')::date + ${days}::integer <= ${day}::date`,
            ),
          ),
        )
        .orderBy(asc(r.id))
        .limit(PERFORMANCE_DAILY_BATCH)
        .for('update');
      const now = new Date();
      for (const row of rows)
        await finalise.finaliseInTx(
          tx,
          scope,
          row.id,
          `Finalised automatically after ${days} days without acknowledgement.`,
          now,
        );
      return rows.length;
    },
  };
}
