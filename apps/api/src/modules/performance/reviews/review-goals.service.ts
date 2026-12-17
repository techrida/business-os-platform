import type { PerformanceGoalDto, PerformanceGoalStatus, PutReviewGoalsBody } from '@bos/contracts';
import { performanceGoals, performanceReviews, scoped } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { PerformanceCaller } from '../performance.caller';
import { checkScore, goalsEditable } from './review-rules';
import { seesGoals } from './review-visibility';
import { badRequest, partNotWritable, reviewStatusInvalid, staleVersion } from './reviews.errors';
import { PerformanceReviewsService } from './reviews.service';

interface ComputedGoal {
  id: string | undefined;
  title: string;
  measure: string | null;
  target: string | null;
  weight: string | null;
  status: PerformanceGoalStatus;
  selfScore: string | null;
  managerScore: string | null;
  sortOrder: number;
}

@Injectable()
export class PerformanceGoalsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly reviews: PerformanceReviewsService,
  ) {}

  list(id: string): Promise<PerformanceGoalDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { bundle, viewer } = await this.reviews.requireReadable(
          tx,
          scope,
          principal,
          id,
          null,
        );
        if (!seesGoals(viewer)) return [];
        return this.reviews.goalDtos(tx, scope, bundle, viewer);
      },
      READ_ONLY,
    );
  }

  put(id: string, body: PutReviewGoalsBody): Promise<PerformanceGoalDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const { bundle, viewer } = await this.reviews.requireReadable(
        tx,
        scope,
        principal,
        id,
        'update',
      );
      const { review, cycle, spec } = bundle;
      if (!spec.goalsEnabled) {
        throw badRequest("Goals are turned off in this review's template.");
      }

      const role = viewer.isEmployee ? 'employee' : viewer.isReviewManager ? 'manager' : null;
      if (role === null) {
        throw partNotWritable('Only the employee and their manager can change goals.');
      }
      if (!goalsEditable(role, review.status, cycle.status)) {
        throw reviewStatusInvalid();
      }
      if (body.expectedVersion !== review.version) {
        throw staleVersion();
      }

      const storedRows = await tx
        .select()
        .from(performanceGoals)
        .where(scoped(scope).where(performanceGoals, eq(performanceGoals.reviewId, id)))
        .for('update');
      const stored = new Map(storedRows.map((r) => [r.id, r]));

      const seenIds = new Set<string>();
      for (const item of body.goals) {
        if (item.id === undefined) continue;
        if (!stored.has(item.id)) {
          throw badRequest('Goal not found in this review.');
        }
        if (seenIds.has(item.id)) {
          throw badRequest('A goal is listed twice.');
        }
        seenIds.add(item.id);
      }

      const removedIds: string[] = [];
      for (const [goalId, old] of stored) {
        if (seenIds.has(goalId)) continue;
        if (role === 'employee' && old.status !== 'proposed') {
          throw partNotWritable('Only the manager can remove an agreed or dropped goal.');
        }
        removedIds.push(goalId);
      }

      const scoreOrNull = (val: number | null | undefined): string | null =>
        val === undefined || val === null ? null : checkScore(spec, val, 'Scores');
      const weightOrNull = (val: number | null | undefined): string | null =>
        val === undefined || val === null ? null : new Dec(val).toFixed(2);

      const computed: ComputedGoal[] = body.goals.map((item, i) => {
        const old = item.id !== undefined ? stored.get(item.id) : undefined;
        if (role === 'employee') {
          if (old === undefined || old.status === 'proposed') {
            return {
              id: item.id,
              title: item.title,
              measure: item.measure ?? null,
              target: item.target ?? null,
              weight: weightOrNull(item.weight),
              status: 'proposed',
              selfScore: scoreOrNull(item.selfScore),
              managerScore: old?.managerScore ?? null,
              sortOrder: i,
            };
          }
          return {
            id: item.id,
            title: old.title,
            measure: old.measure,
            target: old.target,
            weight: old.weight,
            status: old.status,
            selfScore: scoreOrNull(item.selfScore),
            managerScore: old.managerScore,
            sortOrder: i,
          };
        }

        return {
          id: item.id,
          title: item.title,
          measure: item.measure ?? null,
          target: item.target ?? null,
          weight: weightOrNull(item.weight),
          status: item.status,
          selfScore: old?.selfScore ?? null,
          managerScore: scoreOrNull(item.managerScore),
          sortOrder: i,
        };
      });

      let weightSum = new Dec(0);
      for (const row of computed) {
        if (row.status === 'dropped' || row.weight === null) continue;
        weightSum = weightSum.plus(row.weight);
      }
      if (weightSum.gt(100)) {
        throw badRequest('Goal weights add up to more than 100.');
      }

      const now = this.reviews.now();
      if (removedIds.length > 0) {
        await tx
          .delete(performanceGoals)
          .where(
            scoped(scope).where(
              performanceGoals,
              and(eq(performanceGoals.reviewId, id), inArray(performanceGoals.id, removedIds)),
            ),
          );
      }

      const toInsert: Array<{
        tenantId: string;
        organizationId: string;
        reviewId: string;
        title: string;
        measure: string | null;
        target: string | null;
        weight: string | null;
        status: PerformanceGoalStatus;
        selfScore: string | null;
        managerScore: string | null;
        sortOrder: number;
      }> = [];

      for (const next of computed) {
        if (next.id === undefined) {
          toInsert.push({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            reviewId: id,
            title: next.title,
            measure: next.measure,
            target: next.target,
            weight: next.weight,
            status: next.status,
            selfScore: next.selfScore,
            managerScore: next.managerScore,
            sortOrder: next.sortOrder,
          });
          continue;
        }
        const old = stored.get(next.id)!;
        const changed =
          old.title !== next.title ||
          old.measure !== next.measure ||
          old.target !== next.target ||
          old.weight !== next.weight ||
          old.status !== next.status ||
          old.selfScore !== next.selfScore ||
          old.managerScore !== next.managerScore ||
          old.sortOrder !== next.sortOrder;
        if (changed) {
          await tx
            .update(performanceGoals)
            .set({
              title: next.title,
              measure: next.measure,
              target: next.target,
              weight: next.weight,
              status: next.status,
              selfScore: next.selfScore,
              managerScore: next.managerScore,
              sortOrder: next.sortOrder,
              version: sql`${performanceGoals.version} + 1`,
              updatedAt: now,
            })
            .where(scoped(scope).where(performanceGoals, eq(performanceGoals.id, old.id)));
        }
      }

      if (toInsert.length > 0) {
        await tx.insert(performanceGoals).values(toInsert);
      }

      await tx
        .update(performanceReviews)
        .set({ version: sql`${performanceReviews.version} + 1`, updatedAt: now })
        .where(scoped(scope).where(performanceReviews, eq(performanceReviews.id, id)));

      const reloaded = await this.reviews.loadBundle(tx, scope, id, null);
      return this.reviews.goalDtos(tx, scope, reloaded!, viewer);
    });
  }
}
