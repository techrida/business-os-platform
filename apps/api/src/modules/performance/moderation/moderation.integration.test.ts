import 'reflect-metadata';

import { performanceReviews, scoped } from '@bos/db';
import { HttpException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { READ_ONLY, systemActor, withTx } from '../../../platform/db/tx';
import {
  buildModeration,
  closeReviewWorld,
  createReviewWorld,
  DAY20,
  fakeCaller,
  HR,
  OWN,
  setCycleStatus,
  type ReviewWorld,
} from './test/moderation-harness';
import { reviewContentSha256 } from './review-hash';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: ReviewWorld;

beforeAll(async () => {
  world = await createReviewWorld();
});
afterAll(async () => {
  await closeReviewWorld(world);
});

describe('performance moderation integration', () => {
  it('W1-W4 HR moderates and releases, the employee acknowledges, and HR finalises the frozen content', async () => {
    await setCycleStatus(world, 'manager_review');
    const manager = buildModeration(world, fakeCaller(world, world.users.mgr, OWN), DAY20);
    const saved = await manager.parts.save(world.reviewId, 'manager', {
      answers: {
        overall_rating: { rating: 4, text: null },
        highlights: { rating: null, text: 'Strong delivery' },
      },
      managerRating: 4,
    });
    const part = saved.parts.find((item) => item.partKind === 'manager');
    expect(part).toBeDefined();
    await manager.parts.submit(world.reviewId, 'manager', { expectedVersion: part!.version });
    await setCycleStatus(world, 'moderation');

    const hr = buildModeration(world, fakeCaller(world, world.users.hr, HR), DAY20);
    const submitted = await hr.reviews.get(world.reviewId);
    const moderated = await hr.moderation.moderate(world.reviewId, {
      expectedVersion: submitted.version,
    });
    expect(moderated.status).toBe('moderated');
    expect(moderated.managerRating).toBe('4.00');
    expect(moderated.finalRating).toBe('4.00');

    const released = await hr.moderation.release(world.reviewId, {
      expectedVersion: moderated.version,
    });
    expect(released.status).toBe('released');
    expect((await hr.notifyRows()).map((row) => row.dedupeKey)).toContain(
      `people.review.released:${world.reviewId}`,
    );
    await expect(
      hr.moderation.finalise(world.reviewId, { expectedVersion: released.version }),
    ).rejects.toBeInstanceOf(HttpException);
    const employee = buildModeration(world, fakeCaller(world, world.users.emp, OWN), DAY20);
    const employeeView = await employee.reviews.get(world.reviewId);
    expect(employeeView.parts.map((item) => item.partKind)).toContain('manager');
    expect(employeeView.finalRating).toBe('4.00');
    expect('moderationNote' in employeeView).toBe(false);

    const acknowledged = await employee.moderation.acknowledge(world.reviewId, {
      expectedVersion: released.version,
      comment: '  ',
      disagrees: true,
    });
    expect(acknowledged.status).toBe('acknowledged');
    expect(acknowledged.acknowledgementComment).toBeNull();
    expect(acknowledged.employeeDisagrees).toBe(true);
    const finalised = await hr.moderation.finalise(world.reviewId, {
      expectedVersion: acknowledged.version,
    });
    expect(finalised.status).toBe('finalised');
    expect(finalised.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    const current = await withTx(
      world.db,
      world.scopeA,
      systemActor('h26-test'),
      async (tx) => {
        const [row] = await tx
          .select()
          .from(performanceReviews)
          .where(
            scoped(world.scopeA).where(
              performanceReviews,
              eq(performanceReviews.id, world.reviewId),
            ),
          );
        const input = await hr.finaliser.hashInputOf(
          tx,
          world.scopeA,
          world.reviewId,
          row?.finalisedAt ?? null,
        );
        return { row, sha: input ? reviewContentSha256(input) : null };
      },
      READ_ONLY,
    );
    expect(current.row?.contentSha256).toBe(current.sha);
    const audits = await hr.auditRows('performance.review.finalised');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.meta).toEqual({ contentSha256: current.sha });

    const conflict = async (operation: Promise<unknown>) => {
      try {
        await operation;
        throw new Error('expected a conflict');
      } catch (error) {
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(409);
      }
    };
    await conflict(employee.parts.save(world.reviewId, 'self', { answers: {} }));
    await conflict(
      employee.parts.submit(world.reviewId, 'self', { expectedVersion: finalised.version }),
    );
    await conflict(
      employee.goals.put(world.reviewId, { expectedVersion: finalised.version, goals: [] }),
    );
    await conflict(manager.parts.invite(world.reviewId, { projectId: world.projectP1 }));
    await conflict(hr.moderation.moderate(world.reviewId, { expectedVersion: finalised.version }));
    await conflict(hr.moderation.release(world.reviewId, { expectedVersion: finalised.version }));
    await conflict(
      employee.moderation.acknowledge(world.reviewId, {
        expectedVersion: finalised.version,
        disagrees: false,
      }),
    );
    await conflict(
      hr.moderation.finalise(world.reviewId, {
        expectedVersion: finalised.version,
        reason: 'Retry',
      }),
    );
    const still = await employee.reviews.get(world.reviewId);
    expect(still.contentSha256).toBe(finalised.contentSha256);
  });

  it('W6 an addendum is added after finalise without changing the frozen review row', async () => {
    const hr = buildModeration(world, fakeCaller(world, world.users.hr, HR), DAY20);
    const before = await hr.reviews.get(world.reviewId);
    const [rowBefore] = await withTx(
      world.db,
      world.scopeA,
      systemActor('h26-test'),
      (tx) =>
        tx
          .select({ version: performanceReviews.version, updatedAt: performanceReviews.updatedAt })
          .from(performanceReviews)
          .where(
            scoped(world.scopeA).where(
              performanceReviews,
              eq(performanceReviews.id, world.reviewId),
            ),
          ),
      READ_ONLY,
    );
    expect(before.status).toBe('finalised');
    const saved = await hr.moderation.addAddendum(world.reviewId, {
      answers: { overall_rating: { rating: 5, text: null } },
      note: 'Rating corrected after appeal',
    });
    expect(saved.version).toBe(before.version);
    const [rowAfter] = await withTx(
      world.db,
      world.scopeA,
      systemActor('h26-test'),
      (tx) =>
        tx
          .select({ version: performanceReviews.version, updatedAt: performanceReviews.updatedAt })
          .from(performanceReviews)
          .where(
            scoped(world.scopeA).where(
              performanceReviews,
              eq(performanceReviews.id, world.reviewId),
            ),
          ),
      READ_ONLY,
    );
    expect(rowAfter).toEqual(rowBefore);
    expect(saved.contentSha256).toBe(before.contentSha256);
    const employee = buildModeration(world, fakeCaller(world, world.users.emp, OWN), DAY20);
    const employeeView = await employee.reviews.get(world.reviewId);
    const addendum = employeeView.parts.find((part) => part.partKind === 'addendum');
    expect(addendum?.status).toBe('submitted');
    expect(addendum?.answers).toMatchObject({
      overall_rating: { rating: 5, text: null },
      _note: { rating: null, text: 'Rating corrected after appeal' },
    });
    expect(employeeView.contentSha256).toBe(before.contentSha256);
    await expect(
      hr.moderation.addAddendum(world.reviewId, {
        answers: { highlights: { rating: 3, text: null } },
        note: 'Correction',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
