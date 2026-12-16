import { employees, performanceReviews, scoped } from '@bos/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { EmployeesService } from '../../employees/employees.service';

@Injectable()
export class PerformanceReleaseService {
  constructor(
    private readonly notify: NotifyService,
    private readonly employees: EmployeesService,
  ) {}

  async actorNameFor(
    tx: DbTransaction,
    scope: TxScope,
    actorUserId: string | null,
  ): Promise<string> {
    if (actorUserId === null) return 'HR';
    const ref = await this.employees.employeeForUser(tx, scope, actorUserId);
    return ref?.displayName ?? 'HR';
  }

  async releaseInTx(
    tx: DbTransaction,
    scope: TxScope,
    reviewId: string,
    actorName: string,
    now: Date,
  ): Promise<boolean> {
    const r = performanceReviews;
    const [updated] = await tx
      .update(r)
      .set({
        status: 'released',
        releasedAt: now,
        version: sql`${r.version} + 1`,
        updatedAt: now,
      })
      .where(scoped(scope).where(r, and(eq(r.id, reviewId), eq(r.status, 'moderated'))))
      .returning({ id: r.id, employeeId: r.employeeId });
    if (!updated) return false;
    const [employee] = await tx
      .select({ userId: employees.userId })
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, updated.employeeId)));
    if (employee?.userId) {
      const linkPath = `/performance/reviews/${reviewId}`;
      await this.notify.notifyUser(tx, {
        userId: employee.userId,
        title: 'Your review is released',
        body: 'Your performance review is ready to read and acknowledge.',
        link: linkPath,
        email: { template: 'people.review.released', vars: { actorName, linkPath } },
        dedupeKey: `people.review.released:${reviewId}`,
      });
    }
    return true;
  }

  async releaseModeratedOfCycle(
    tx: DbTransaction,
    scope: TxScope,
    cycleId: string,
    actorName: string,
    now: Date,
  ): Promise<number> {
    const r = performanceReviews;
    const rows = await tx
      .select({ id: r.id })
      .from(r)
      .where(scoped(scope).where(r, and(eq(r.cycleId, cycleId), eq(r.status, 'moderated'))))
      .orderBy(asc(r.id))
      .for('update');
    for (const row of rows) await this.releaseInTx(tx, scope, row.id, actorName, now);
    return rows.length;
  }
}
