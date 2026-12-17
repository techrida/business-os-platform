import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { employees, performanceReviews } from '@bos/db';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import {
  buildServices,
  closeReviewWorld,
  createReviewWorld,
  DAY7,
  fakeCaller,
  HR,
  OWN,
  type ReviewWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: ReviewWorld;

beforeAll(async () => {
  w = await createReviewWorld();
});

afterAll(async () => {
  await closeReviewWorld(w);
});

describe('reviews integration', () => {
  it('W7 each caller reads only what the visibility table allows', async () => {
    const empSvc = buildServices(w, fakeCaller(w, w.users.emp, OWN), DAY7);
    const mgrSvc = buildServices(w, fakeCaller(w, w.users.mgr, OWN), DAY7);
    const curSvc = buildServices(w, fakeCaller(w, w.users.cur, OWN), DAY7);
    const pmSvc = buildServices(w, fakeCaller(w, w.users.pm, OWN), DAY7);
    const hrSvc = buildServices(w, fakeCaller(w, w.users.hr, HR), DAY7);
    const otherSvc = buildServices(w, fakeCaller(w, w.users.other, OWN), DAY7);
    const a2Svc = buildServices(w, fakeCaller(w, w.users.emp, OWN, w.scopeB), DAY7);

    const selfSaved = await empSvc.parts.save(w.reviewId, 'self', {
      answers: {
        overall_rating: { rating: 4, text: null },
        highlights: { rating: null, text: 'Built forms' },
      },
    });
    const afterSelf = await empSvc.parts.submit(w.reviewId, 'self', {
      expectedVersion: selfSaved.parts[0]!.version,
    });
    await empSvc.goals
      .put(w.reviewId, {
        expectedVersion: afterSelf.version,
        goals: [{ title: 'Goal 1', status: 'proposed' }],
      })
      .catch(() => undefined);

    // Goal with managerScore set by manager before manager submit.
    const latestForGoal = await mgrSvc.reviews.get(w.reviewId);
    await mgrSvc.goals.put(w.reviewId, {
      expectedVersion: latestForGoal.version,
      goals: [{ title: 'Goal 1', status: 'agreed', managerScore: 4 }],
    });

    await mgrSvc.parts.invite(w.reviewId, { projectId: w.projectP1 });
    const pmSaved = await pmSvc.parts.save(w.reviewId, 'pm_feedback', {
      expectedVersion: 1,
      projectId: w.projectP1,
      answers: { collaboration: { rating: null, text: 'Helpful' } },
    });
    const pmPart = pmSaved.parts.find((p) => p.partKind === 'pm_feedback')!;
    await pmSvc.parts.submit(w.reviewId, 'pm_feedback', {
      expectedVersion: pmPart.version,
      projectId: w.projectP1,
    });

    const mgrSaved = await mgrSvc.parts.save(w.reviewId, 'manager', {
      answers: {
        overall_rating: { rating: 4, text: null },
        highlights: { rating: null, text: 'Strong delivery' },
      },
      managerRating: 4,
    });
    const mgrPart = mgrSaved.parts.find((p) => p.partKind === 'manager')!;
    await mgrSvc.parts.submit(w.reviewId, 'manager', { expectedVersion: mgrPart.version });

    const empView = await empSvc.reviews.get(w.reviewId);
    expect(empView.parts.map((p) => p.partKind)).toEqual(['self']);
    expect('managerRating' in empView).toBe(false);
    expect('moderationNote' in empView).toBe(false);
    expect(empView.goals).toHaveLength(1);
    expect('managerScore' in empView.goals[0]!).toBe(false);

    const mgrView = await mgrSvc.reviews.get(w.reviewId);
    expect(mgrView.parts.map((p) => p.partKind).sort()).toEqual(['manager', 'pm_feedback', 'self']);
    expect(mgrView.managerRating).toBe('4.00');
    expect('moderationNote' in mgrView).toBe(false);

    const curView = await curSvc.reviews.get(w.reviewId);
    expect(curView.parts.map((p) => p.partKind).sort()).toEqual(['manager', 'pm_feedback', 'self']);
    expect(curView.managerRating).toBe('4.00');

    const pmView = await pmSvc.reviews.get(w.reviewId);
    expect(pmView.parts.map((p) => p.partKind)).toEqual(['pm_feedback']);
    expect(pmView.goals).toEqual([]);
    expect('managerRating' in pmView).toBe(false);
    expect(pmView.attachmentDocumentIds).toEqual([]);

    const hrView = await hrSvc.reviews.get(w.reviewId);
    expect(hrView.parts).toHaveLength(3);
    expect('moderationNote' in hrView).toBe(true);

    await expect(otherSvc.reviews.get(w.reviewId)).rejects.toThrow(HttpException);
    await expect(a2Svc.reviews.get(w.reviewId)).rejects.toThrow(HttpException);
  });

  it('W11 lists by view, with my turn and due dates', async () => {
    const world = await createReviewWorld();
    try {
      await withTx(world.db, world.scopeA, systemActor('test'), async (tx) => {
        await tx.insert(performanceReviews).values({
          ...world.scopeA,
          cycleId: world.cycleId,
          employeeId: world.emps.other,
          managerEmployeeId: world.emps.mgr,
          status: 'not_started',
        });
      });

      const empRev = buildServices(world, fakeCaller(world, world.users.emp, OWN), DAY7).reviews;
      const mgrParts = buildServices(world, fakeCaller(world, world.users.mgr, OWN), DAY7).parts;
      const mgrRev = buildServices(world, fakeCaller(world, world.users.mgr, OWN), DAY7).reviews;
      const curRev = buildServices(world, fakeCaller(world, world.users.cur, OWN), DAY7).reviews;
      const pmRev = buildServices(world, fakeCaller(world, world.users.pm, OWN), DAY7).reviews;
      const hrRev = buildServices(world, fakeCaller(world, world.users.hr, HR), DAY7).reviews;

      await mgrParts.invite(world.reviewId, { projectId: world.projectP1 });

      const mine = await empRev.list({ view: 'mine', limit: 50, offset: 0 });
      expect(mine.total).toBe(1);
      expect(mine.items).toHaveLength(1);
      expect(mine.items[0]).toMatchObject({ myTurn: true, dueOn: '2026-12-10' });

      const teamMgr = await mgrRev.list({ view: 'team', limit: 50, offset: 0 });
      expect(teamMgr.total).toBe(2);
      expect(teamMgr.items.every((i) => !i.myTurn)).toBe(true);

      const teamCur = await curRev.list({ view: 'team', limit: 50, offset: 0 });
      expect(teamCur.total).toBe(1);
      expect(teamCur.items[0]?.employee.id).toBe(world.emps.emp);

      const feedback = await pmRev.list({ view: 'feedback', limit: 50, offset: 0 });
      expect(feedback.total).toBe(1);
      expect(feedback.items[0]?.myTurn).toBe(true);

      await expect(empRev.list({ view: 'all', limit: 50, offset: 0 })).rejects.toThrow(
        ForbiddenException,
      );

      const allHr = await hrRev.list({ view: 'all', limit: 50, offset: 0 });
      expect(allHr.total).toBe(2);

      const filtered = await empRev.list({ employeeId: world.emps.other, limit: 50, offset: 0 });
      expect(filtered).toEqual({ items: [], total: 0 });
    } finally {
      await closeReviewWorld(world);
    }
  });

  it('W12 saving and submitting never puts answers in the audit trail', async () => {
    const world = await createReviewWorld();
    try {
      const { parts } = buildServices(world, fakeCaller(world, world.users.emp, OWN), DAY7);
      const saved = await parts.save(world.reviewId, 'self', {
        answers: {
          overall_rating: { rating: 4, text: null },
          highlights: { rating: null, text: 'Secret reflection text' },
        },
      });
      const partId = saved.parts[0]!.id;
      await parts.submit(world.reviewId, 'self', { expectedVersion: 1 });

      const { rows } = await world.ownerPool.query<{
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      }>(
        `SELECT before, after FROM audit.audit_events
          WHERE tenant_id = $1 AND entity_type = 'performance_review_parts' AND entity_id = $2`,
        [world.scopeA.tenantId, partId],
      );
      expect(rows.length).toBeGreaterThanOrEqual(2);
      for (const row of rows) {
        if (row.before !== null) expect(row.before).not.toHaveProperty('answers');
        if (row.after !== null) expect(row.after).not.toHaveProperty('answers');
        expect(JSON.stringify(row)).not.toContain('Secret reflection text');
      }
      void randomUUID;
      void employees;
    } finally {
      await closeReviewWorld(world);
    }
  });
});
