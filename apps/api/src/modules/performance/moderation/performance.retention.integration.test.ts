import 'reflect-metadata';

import {
  documents,
  performanceCycles,
  performanceReviewParts,
  performanceReviews,
  scoped,
} from '@bos/db';
import type { DocumentsService } from '../../../platform/documents/documents.service';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { closeReviewWorld, createReviewWorld, type ReviewWorld } from '../reviews/test/harness';
import { PerformanceReviewsRetentionHandler } from './performance.retention';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: ReviewWorld;

beforeAll(async () => {
  world = await createReviewWorld();
});

afterAll(async () => {
  await closeReviewWorld(world);
});

describe('performance review retention', () => {
  it('W7 purges answers and attachments of closed cycles once while keeping ratings and hash', async () => {
    const submittedAt = new Date('2025-12-20T06:00:00Z');
    const documentId = await withTx(
      world.db,
      world.scopeA,
      systemActor('h26-retention-test'),
      async (tx) => {
        for (const [partKind, authorEmployeeId] of [
          ['self', world.emps.emp],
          ['manager', world.emps.mgr],
        ] as const) {
          await tx.insert(performanceReviewParts).values({
            tenantId: world.scopeA.tenantId,
            organizationId: world.scopeA.organizationId,
            reviewId: world.reviewId,
            partKind,
            authorEmployeeId,
            answers: { overall_rating: { rating: 4, text: null } },
            status: 'submitted',
            submittedAt,
          });
        }
        const [doc] = await tx
          .insert(documents)
          .values({
            tenantId: world.scopeA.tenantId,
            organizationId: world.scopeA.organizationId,
            ownerType: 'performance_review',
            ownerId: world.reviewId,
          })
          .returning({ id: documents.id });
        await tx
          .update(performanceReviews)
          .set({
            status: 'finalised',
            finalisedAt: submittedAt,
            managerRating: '4.00',
            finalRating: '4.00',
            acknowledgedAt: submittedAt,
            contentSha256: 'a'.repeat(64),
          })
          .where(
            scoped(world.scopeA).where(
              performanceReviews,
              eq(performanceReviews.id, world.reviewId),
            ),
          );
        return doc!.id;
      },
    );
    await withTx(world.db, world.scopeA, systemActor('h26-retention-test'), async (tx) => {
      await tx
        .update(performanceCycles)
        .set({ status: 'closed', closedAt: new Date('2026-01-10T04:00:00Z') })
        .where(
          scoped(world.scopeA).where(performanceCycles, eq(performanceCycles.id, world.cycleId)),
        );
    });
    const purgeBytes = vi.fn(async (tx: DbTransaction, scope: TxScope, documentId: string) => {
      await tx
        .update(documents)
        .set({ removedAt: new Date() })
        .where(scoped(scope).where(documents, eq(documents.id, documentId)));
      return true;
    });
    const handler = new PerformanceReviewsRetentionHandler({
      purgeBytes,
    } as unknown as DocumentsService);
    const purge = (cutOff: string) =>
      withTx(world.db, world.scopeA, systemActor('people.retention'), (tx) =>
        handler.purge(tx, world.scopeA, cutOff),
      );

    expect(await purge('2026-01-10')).toBe(0);
    expect(await purge('2026-06-01')).toBe(3);
    expect(await purge('2026-06-01')).toBe(0);
    expect(purgeBytes).toHaveBeenCalledTimes(1);
    const [document] = await withTx(
      world.db,
      world.scopeA,
      systemActor('h26-retention-test'),
      (tx) =>
        tx
          .select()
          .from(documents)
          .where(scoped(world.scopeA).where(documents, eq(documents.id, documentId))),
    );
    expect(document?.removedAt).not.toBeNull();
    const rows = await withTx(world.db, world.scopeA, systemActor('h26-retention-test'), (tx) =>
      tx
        .select()
        .from(performanceReviewParts)
        .where(
          scoped(world.scopeA).where(
            performanceReviewParts,
            eq(performanceReviewParts.reviewId, world.reviewId),
          ),
        ),
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.answers === null && row.answersPurgedAt !== null)).toBe(true);
    expect(rows.map((row) => row.version)).toEqual([1, 1]);
    const [review] = await withTx(world.db, world.scopeA, systemActor('h26-retention-test'), (tx) =>
      tx
        .select()
        .from(performanceReviews)
        .where(
          scoped(world.scopeA).where(performanceReviews, eq(performanceReviews.id, world.reviewId)),
        ),
    );
    expect(review).toMatchObject({
      managerRating: '4.00',
      finalRating: '4.00',
      acknowledgedAt: submittedAt,
      contentSha256: 'a'.repeat(64),
    });
  });
});
