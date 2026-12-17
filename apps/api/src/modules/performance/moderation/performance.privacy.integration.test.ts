import 'reflect-metadata';

import {
  createStaffUser,
  performanceCycles,
  performanceReviewParts,
  performanceReviews,
  scoped,
} from '@bos/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, vi } from 'vitest';

import {
  definePrivacyRows,
  privacyGrants,
  runPrivacyMatrix,
  type PrivacyViewer,
} from '../../../test/people-privacy-matrix';
import { systemActor, withTx } from '../../../platform/db/tx';
import {
  buildModeration,
  closeReviewWorld,
  createReviewWorld,
  DAY20,
  fakeCaller,
  type ReviewWorld,
} from './test/moderation-harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

interface World extends ReviewWorld {
  scope: ReviewWorld['scopeA'];
  userIds: Record<PrivacyViewer, string>;
}

let world: World;

beforeAll(async () => {
  const base = await createReviewWorld();
  const extra = async (role: 'finance' | 'accountant' | 'management' | 'founder') =>
    (
      await createStaffUser(base.appPool, {
        tenantId: base.scopeA.tenantId,
        organizationId: base.scopeA.organizationId,
        idpOrgId: base.idpOrgId,
        roleKeys: [role],
      })
    ).userId;
  world = Object.assign(base, {
    scope: base.scopeA,
    userIds: {
      self: base.users.emp,
      manager: base.users.mgr,
      hr: base.users.hr,
      finance: await extra('finance'),
      accountant: await extra('accountant'),
      management: await extra('management'),
      founder: await extra('founder'),
      other_staff: base.users.other,
    },
  });
  await withTx(world.db, world.scopeA, systemActor('h26-privacy-test'), async (tx) => {
    await tx
      .update(performanceCycles)
      .set({ status: 'moderation' })
      .where(
        scoped(world.scopeA).where(performanceCycles, eq(performanceCycles.id, world.cycleId)),
      );
    await tx.insert(performanceReviewParts).values({
      tenantId: world.scopeA.tenantId,
      organizationId: world.scopeA.organizationId,
      reviewId: world.reviewId,
      partKind: 'manager',
      authorEmployeeId: world.emps.mgr,
      answers: { overall_rating: { rating: 4, text: null } },
      status: 'submitted',
      submittedAt: DAY20(),
    });
    await tx
      .update(performanceReviews)
      .set({
        status: 'moderated',
        managerRating: '4.00',
        finalRating: '4.00',
        moderationNote: 'Calibrated against the team',
      })
      .where(
        scoped(world.scopeA).where(performanceReviews, eq(performanceReviews.id, world.reviewId)),
      );
  });
});

afterAll(async () => {
  await closeReviewWorld(world);
});

const rows = definePrivacyRows<World>([
  {
    data: 'Performance: manager evaluation and final rating',
    expect: {
      self: 'hidden',
      manager: 'sees',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    async probe(w, viewer) {
      try {
        const dto = await buildModeration(
          w,
          fakeCaller(w, w.userIds[viewer], privacyGrants(viewer) as Map<string, 'own' | 'all'>),
          DAY20,
        ).reviews.get(w.reviewId);
        return 'managerRating' in dto && dto.parts.some((part) => part.partKind === 'manager')
          ? 'sees'
          : 'hidden';
      } catch {
        return 'hidden';
      }
    },
  },
  {
    data: 'Performance: HR moderation note',
    expect: {
      self: 'hidden',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    async probe(w, viewer) {
      try {
        const dto = await buildModeration(
          w,
          fakeCaller(w, w.userIds[viewer], privacyGrants(viewer) as Map<string, 'own' | 'all'>),
          DAY20,
        ).reviews.get(w.reviewId);
        return 'moderationNote' in dto ? 'sees' : 'hidden';
      } catch {
        return 'hidden';
      }
    },
  },
]);

runPrivacyMatrix('performance privacy rows (H26)', () => world, rows);
