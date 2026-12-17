import 'reflect-metadata';

import { notifications, performanceCycles, performanceReviews, scoped } from '@bos/db';
import type { NotifyInput, NotifyService } from '../../../platform/notify/notify.service';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { systemActor, withTx, type DbTransaction } from '../../../platform/db/tx';
import { closeReviewWorld, createReviewWorld, type ReviewWorld } from '../reviews/test/harness';
import { performanceAutoFinaliseStep, performanceReminderStep } from './performance.daily';
import { PerformanceFinaliseService } from './review-finalise.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: ReviewWorld;

beforeAll(async () => {
  world = await createReviewWorld();
});

afterAll(async () => {
  await closeReviewWorld(world);
});

describe('performance daily steps', () => {
  it('W8 reminds the employee and manager three days before their due date once', async () => {
    await withTx(world.db, world.scopeA, systemActor('h26-daily-test'), async (tx) => {
      await tx
        .update(performanceCycles)
        .set({ status: 'self_review', selfDue: '2026-12-23', managerDue: '2026-12-23' })
        .where(
          scoped(world.scopeA).where(performanceCycles, eq(performanceCycles.id, world.cycleId)),
        );
      await tx
        .update(performanceReviews)
        .set({ status: 'not_started' })
        .where(
          scoped(world.scopeA).where(performanceReviews, eq(performanceReviews.id, world.reviewId)),
        );
    });
    const notify: NotifyService = {
      notifyUser: async (tx: DbTransaction, input: NotifyInput) => {
        await tx
          .insert(notifications)
          .values({
            tenantId: world.scopeA.tenantId,
            organizationId: world.scopeA.organizationId,
            userId: input.userId,
            title: input.title,
            body: input.body,
            link: input.link,
            dedupeKey: input.dedupeKey,
          })
          .onConflictDoNothing();
      },
    } as unknown as NotifyService;
    const run = (day: string) =>
      withTx(world.db, world.scopeA, systemActor('people.daily'), (tx) =>
        performanceReminderStep(notify).run(tx, world.scopeA, day),
      );

    expect(await run('2026-12-20')).toBe(2);
    expect(await run('2026-12-20')).toBe(2);
    expect(await run('2026-12-21')).toBe(0);
    const rows = await withTx(world.db, world.scopeA, systemActor('h26-daily-test'), (tx) =>
      tx
        .select({ userId: notifications.userId, dedupeKey: notifications.dedupeKey })
        .from(notifications)
        .where(
          scoped(world.scopeA).where(
            notifications,
            and(
              inArray(notifications.dedupeKey, [
                `people.review.reminder:self:${world.reviewId}`,
                `people.review.reminder:manager:${world.reviewId}`,
              ]),
            ),
          ),
        ),
    );
    expect(rows.map((row) => row.userId).sort()).toEqual([world.users.emp, world.users.mgr].sort());
  });

  it('W9 auto-finalises only when the setting is set and the Kathmandu day has arrived', async () => {
    await withTx(world.db, world.scopeA, systemActor('h26-daily-test'), async (tx) => {
      await tx
        .update(performanceReviews)
        .set({ status: 'released', releasedAt: new Date('2026-11-20T06:00:00Z') })
        .where(
          scoped(world.scopeA).where(performanceReviews, eq(performanceReviews.id, world.reviewId)),
        );
    });
    const finalise = new PerformanceFinaliseService(new AuditService(world.db));
    const run = (day: string) =>
      withTx(world.db, world.scopeA, systemActor('people.daily'), (tx) =>
        performanceAutoFinaliseStep(finalise).run(tx, world.scopeA, day),
      );
    expect(await run('2026-11-30')).toBe(0);
    await withTx(world.db, world.scopeA, systemActor('h26-daily-test'), async (tx) => {
      await tx.execute(sql`
        INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
        VALUES (${world.scopeA.tenantId}::uuid, ${world.scopeA.organizationId}::uuid,
                'people.performance.auto_finalise_days', 1, '10'::jsonb)`);
    });
    expect(await run('2026-11-29')).toBe(0);
    expect(await run('2026-11-30')).toBe(1);
    const [review] = await withTx(world.db, world.scopeA, systemActor('h26-daily-test'), (tx) =>
      tx
        .select()
        .from(performanceReviews)
        .where(
          scoped(world.scopeA).where(performanceReviews, eq(performanceReviews.id, world.reviewId)),
        ),
    );
    expect(review).toMatchObject({
      status: 'finalised',
      finaliseReason: 'Finalised automatically after 10 days without acknowledgement.',
    });
  });
});
