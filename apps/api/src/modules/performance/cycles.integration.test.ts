// Integration test of review cycles on a real Postgres (P7 unit H24, sections 8d and 8e): a cycle needs a published
// version and ordered dates; participants change only in draft and only for current employees of the entity;
// opening keeps the functional manager of the Kathmandu day on each review and tells each participant; the phases
// tell the managers, then release moderated reviews; closing waits for final reviews; discard ends a draft.
// Real: migrations, bos_app queries, the services and ReportingLineService. Faked: the caller, the notifier, the
// clock (Kathmandu day 2026-12-07).
// Run: pnpm --filter @bos/api exec vitest run src/modules/performance/cycles.integration.test.ts
import 'reflect-metadata';

import {
  PERFORMANCE_REVIEW_STATUSES,
  PerformanceCycleDetailDtoSchema,
  type PerformanceTemplateSpec,
} from '@bos/contracts';
import { performanceReviews, scoped } from '@bos/db';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import { performanceWorld, type PerformanceWorld } from './test/performance-world';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SPEC: PerformanceTemplateSpec = {
  ratingScale: { min: 1, max: 5, labels: [{ value: 3, label: 'Meets expectations' }] },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        { id: 'q1', label: 'Overall rating', kind: 'rating', required: true, weight: null },
      ],
    },
  ],
  goalsEnabled: true,
};

const CYCLE = {
  name: '2026 annual',
  periodStart: '2026-01-01',
  periodEnd: '2026-12-31',
  selfDue: '2026-12-20',
  managerDue: '2026-12-31',
};

let w: PerformanceWorld;
let templateId = '';
let versionId = '';
/** Y1's cycle, opened in Y3. */
let cycleId = '';
/** The notices Y3's open sent (vitest clears mocks between tests). */
let openNotices: Parameters<PerformanceWorld['notify']['notifyUser']>[1][] = [];

const reviewsOf = async (id: string) =>
  withTx(
    w.a1.db,
    w.a1.scope,
    systemActor('test'),
    async (tx) =>
      await tx
        .select()
        .from(performanceReviews)
        .where(scoped(w.a1.scope).where(performanceReviews, eq(performanceReviews.cycleId, id))),
  );

const versionOf = async (id: string) => (await w.cycles.get(id)).version;

beforeAll(async () => {
  w = await performanceWorld(drizzle);
  const template = await w.templates.create({ name: 'Annual review', spec: SPEC });
  templateId = template.id;
  versionId = template.versions[0]!.id;
});

afterAll(async () => {
  await w?.close();
});

describe('performance cycles', () => {
  it('Y1 a cycle needs a published version and ordered dates', async () => {
    const good = { ...CYCLE, templateVersionId: versionId };
    await expect(w.cycles.create(good)).rejects.toMatchObject({
      status: 409,
      response: { code: 'template_version_not_published' },
    });
    await w.templates.publish(templateId, versionId, { expectedVersion: 1 });
    await expect(w.cycles.create({ ...good, periodEnd: '2025-12-31' })).rejects.toMatchObject({
      status: 400,
      response: { message: 'The period must end on or after its start.' },
    });
    await expect(
      w.cycles.create({ ...good, selfDue: '2026-12-31', managerDue: '2026-12-20' }),
    ).rejects.toMatchObject({
      status: 400,
      response: { message: 'Due dates must be in order: self-review, manager review, release.' },
    });
    const created = await w.cycles.create(good);
    expect(created).toMatchObject({
      status: 'draft',
      templateName: 'Annual review',
      participants: 0,
      version: 1,
    });
    expect(created.progress).toEqual(
      Object.fromEntries(PERFORMANCE_REVIEW_STATUSES.map((s) => [s, 0])),
    );
    cycleId = created.id;
  });

  it('Y2 participants change only in draft and only for current employees', async () => {
    const both = await w.cycles.putParticipants(cycleId, {
      expectedVersion: 1,
      employeeIds: [w.e1.employeeId, w.e2.employeeId, w.e1.employeeId],
    });
    expect(both.participantList.map((p) => p.id).sort()).toEqual(
      [w.e1.employeeId, w.e2.employeeId].sort(),
    );
    const refused = { status: 400, response: { code: 'bad_request' } };
    await expect(
      w.cycles.putParticipants(cycleId, {
        expectedVersion: 2,
        employeeIds: [w.e1.employeeId, w.e5],
      }),
    ).rejects.toMatchObject(refused);
    await expect(
      w.cycles.putParticipants(cycleId, {
        expectedVersion: 2,
        employeeIds: [w.e1.employeeId, w.e4],
      }),
    ).rejects.toMatchObject(refused);
    const one = await w.cycles.putParticipants(cycleId, {
      expectedVersion: 2,
      employeeIds: [w.e2.employeeId],
    });
    expect(one.participantList.map((p) => p.id)).toEqual([w.e2.employeeId]);
  });

  it('Y3 open creates one review per participant with the manager of that day', async () => {
    await w.cycles.putParticipants(cycleId, {
      expectedVersion: await versionOf(cycleId),
      employeeIds: [w.e1.employeeId, w.e2.employeeId, w.e3],
    });
    await w.setManager(w.e1.employeeId, w.m.employeeId, '2026-12-01');
    await w.setManager(w.e2.employeeId, w.m.employeeId, '2026-12-20');
    w.notify.notifyUser.mockClear();
    const opened = await w.cycles.open(cycleId, { expectedVersion: await versionOf(cycleId) });
    openNotices = w.notify.notifyUser.mock.calls.map(([, n]) => n);
    expect(opened.status).toBe('self_review');
    expect(opened.openedAt).not.toBeNull();
    const reviews = await reviewsOf(cycleId);
    expect(reviews).toHaveLength(3);
    expect(reviews.every((r) => r.status === 'not_started')).toBe(true);
    const managerOf = (employeeId: string) =>
      reviews.find((r) => r.employeeId === employeeId)?.managerEmployeeId;
    expect(managerOf(w.e1.employeeId)).toBe(w.m.employeeId);
    expect(managerOf(w.e2.employeeId)).toBeNull();
    expect(managerOf(w.e3)).toBeNull();
    await w.setManager(w.e3, w.m.employeeId, '2026-12-01');
    expect(
      (await reviewsOf(cycleId)).find((r) => r.employeeId === w.e3)?.managerEmployeeId,
    ).toBeNull();
  });

  it('Y4 open tells each participant with a login', () => {
    const calls = openNotices;
    expect(calls).toHaveLength(2);
    expect(calls.map((n) => n.userId).sort()).toEqual([w.e1.userId, w.e2.userId].sort());
    for (const n of calls) {
      expect(n).toMatchObject({
        link: '/performance/',
        email: {
          template: 'people.review.phase_opened',
          vars: { actorName: w.hrName, linkPath: '/performance/' },
        },
        dedupeKey: `people.review.phase_opened:${cycleId}:self_review:${n.userId}`,
      });
    }
  });

  it('Y5 open is refused without participants or outside draft', async () => {
    const empty = await w.cycles.create({ ...CYCLE, templateVersionId: versionId });
    await expect(w.cycles.open(empty.id, { expectedVersion: 1 })).rejects.toMatchObject({
      status: 409,
      response: { code: 'cycle_no_participants' },
    });
    const version = await versionOf(cycleId);
    const invalid = { status: 409, response: { code: 'cycle_status_invalid' } };
    await expect(w.cycles.open(cycleId, { expectedVersion: version })).rejects.toMatchObject(
      invalid,
    );
    await expect(
      w.cycles.putParticipants(cycleId, { expectedVersion: version, employeeIds: [] }),
    ).rejects.toMatchObject(invalid);
    await expect(
      w.cycles.update(cycleId, { expectedVersion: version, cycle: { name: 'Renamed' } }),
    ).rejects.toMatchObject(invalid);
    await expect(w.cycles.discard(cycleId, { expectedVersion: version })).rejects.toMatchObject(
      invalid,
    );
  });

  it('Y6 next phase tells the managers, then releases moderated reviews', async () => {
    w.notify.notifyUser.mockClear();
    await w.cycles.advance(cycleId, { expectedVersion: await versionOf(cycleId) });
    const calls = w.notify.notifyUser.mock.calls.map(([, n]) => n);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      userId: w.m.userId,
      link: '/performance/team',
      dedupeKey: `people.review.phase_opened:${cycleId}:manager_review:${w.m.userId}`,
    });
    w.notify.notifyUser.mockClear();
    const moderation = await w.cycles.advance(cycleId, {
      expectedVersion: await versionOf(cycleId),
    });
    expect(moderation.status).toBe('moderation');
    expect(w.notify.notifyUser).not.toHaveBeenCalled();
    await w.exec(
      sql`UPDATE app.performance_reviews SET status = 'moderated'
           WHERE cycle_id = ${cycleId} AND employee_id = ${w.e1.employeeId}`,
    );
    const released = await w.cycles.advance(cycleId, { expectedVersion: await versionOf(cycleId) });
    expect(released.status).toBe('released');
    const reviews = await reviewsOf(cycleId);
    const e1 = reviews.find((r) => r.employeeId === w.e1.employeeId);
    expect(e1).toMatchObject({ status: 'released' });
    expect(e1?.releasedAt).not.toBeNull();
    expect(w.notify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: w.e1.userId,
        dedupeKey: `people.review.released:${e1?.id}`,
      }),
    );
    expect(reviews.filter((r) => r.employeeId !== w.e1.employeeId).map((r) => r.status)).toEqual([
      'not_started',
      'not_started',
    ]);
    await expect(
      w.cycles.advance(cycleId, { expectedVersion: released.version }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'cycle_status_invalid' } });
  });

  it('Y7 close waits for every review to be final', async () => {
    await expect(
      w.cycles.close(cycleId, { expectedVersion: await versionOf(cycleId) }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'reviews_not_finalised' } });
    await w.exec(
      sql`UPDATE app.performance_reviews
             SET status = 'finalised', finalised_at = now(), content_sha256 = repeat('a', 64)
           WHERE cycle_id = ${cycleId}`,
    );
    const closed = await w.cycles.close(cycleId, { expectedVersion: await versionOf(cycleId) });
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).not.toBeNull();
  });

  it('Y8 discard ends a draft; detail lists reviews with due dates', async () => {
    const draft = await w.cycles.create({
      ...CYCLE,
      name: 'To discard',
      templateVersionId: versionId,
    });
    await expect(w.cycles.discard(draft.id, { expectedVersion: 1 })).resolves.toMatchObject({
      status: 'discarded',
    });

    // A fresh opened cycle, so every review still waits on the self-review.
    const fresh = await w.cycles.create({ ...CYCLE, name: 'Detail', templateVersionId: versionId });
    await w.cycles.putParticipants(fresh.id, {
      expectedVersion: 1,
      employeeIds: [w.e1.employeeId, w.e2.employeeId, w.e3],
    });
    await w.cycles.open(fresh.id, { expectedVersion: 2 });
    const detail = await w.cycles.get(fresh.id);
    expect(PerformanceCycleDetailDtoSchema.parse(detail)).toEqual(detail);
    expect(detail.reviews).toHaveLength(3);
    for (const review of detail.reviews) {
      expect(review).toMatchObject({ cycleName: 'Detail', dueOn: '2026-12-20', myTurn: false });
      expect(review.employee.displayName).not.toBe('');
      // Y3 gave E3 a manager from 2026-12-01 after its cycle opened; E2's row starts in the future.
      const expected = review.employee.id === w.e2.employeeId ? null : w.m.employeeId;
      expect(review.manager?.id ?? null).toBe(expected);
    }
  });
});
