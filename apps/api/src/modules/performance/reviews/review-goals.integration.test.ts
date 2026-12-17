import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  buildServices,
  closeReviewWorld,
  createReviewWorld,
  DAY7,
  fakeCaller,
  OWN,
  setCycleSpec,
  setReviewStatus,
  SPEC,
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

async function expectError(
  run: () => Promise<unknown>,
  status: number,
  expected: { code?: string; message?: string },
) {
  let caught: { status: number; body: unknown } | undefined;
  try {
    await run();
  } catch (error) {
    if (error instanceof HttpException) {
      caught = { status: error.getStatus(), body: error.getResponse() };
    } else {
      throw error;
    }
  }
  expect(caught?.status).toBe(status);
  if (expected.code) expect(caught?.body).toMatchObject({ code: expected.code });
  if (expected.message) {
    if (typeof caught?.body === 'string') expect(caught.body).toBe(expected.message);
    else expect(caught?.body).toMatchObject({ message: expected.message });
  }
}

describe('review goals integration', () => {
  it('W10 goals: the employee proposes, the manager agrees', async () => {
    const empSvc = buildServices(w, fakeCaller(w, w.users.emp, OWN), DAY7);
    const mgrSvc = buildServices(w, fakeCaller(w, w.users.mgr, OWN), DAY7);

    const rev0 = await empSvc.reviews.get(w.reviewId);
    const empPut = await empSvc.goals.put(w.reviewId, {
      expectedVersion: rev0.version,
      goals: [
        {
          title: 'Ship intake form',
          status: 'agreed',
          weight: 60,
          selfScore: 4,
          managerScore: 5,
        },
        { title: 'Mentor', status: 'proposed', weight: 30 },
      ],
    });
    expect(empPut).toHaveLength(2);
    expect(empPut[0]?.status).toBe('proposed');
    expect(empPut[1]?.status).toBe('proposed');
    expect('managerScore' in empPut[0]!).toBe(false);

    // Manager sets first agreed with managerScore 4; selfScore is kept.
    const rev1 = await mgrSvc.reviews.get(w.reviewId);
    const mgrPut = await mgrSvc.goals.put(w.reviewId, {
      expectedVersion: rev1.version,
      goals: [
        {
          id: empPut[0]!.id,
          title: 'Ship intake form',
          status: 'agreed',
          weight: 60,
          managerScore: 4,
        },
        { id: empPut[1]!.id, title: 'Mentor', status: 'proposed', weight: 30 },
      ],
    });
    expect(mgrPut[0]?.status).toBe('agreed');
    expect(mgrPut[0]?.managerScore).toBe('4.00');
    expect(mgrPut[0]?.selfScore).toBe('4.00');

    // Employee leaves out the agreed goal -> 409.
    const rev2 = await empSvc.reviews.get(w.reviewId);
    await expectError(
      () =>
        empSvc.goals.put(w.reviewId, {
          expectedVersion: rev2.version,
          goals: [{ id: empPut[1]!.id, title: 'Mentor', status: 'proposed', weight: 30 }],
        }),
      409,
      { message: 'Only the manager can remove an agreed or dropped goal.' },
    );

    // Employee weights 60 + 50 -> 400.
    await expectError(
      () =>
        empSvc.goals.put(w.reviewId, {
          expectedVersion: rev2.version,
          goals: [
            { id: empPut[0]!.id, title: 'Ship intake form', status: 'agreed', weight: 60 },
            { id: empPut[1]!.id, title: 'Mentor', status: 'proposed', weight: 50 },
          ],
        }),
      400,
      { message: 'Goal weights add up to more than 100.' },
    );

    // Stale version -> 409.
    await expectError(
      () =>
        empSvc.goals.put(w.reviewId, {
          expectedVersion: rev2.version - 1,
          goals: [
            { id: empPut[0]!.id, title: 'Ship intake form', status: 'agreed', weight: 60 },
            { id: empPut[1]!.id, title: 'Mentor', status: 'proposed', weight: 30 },
          ],
        }),
      409,
      { message: 'This record was changed by someone else; reload it and try again' },
    );

    // List visibility: employee sees no key managerScore, manager sees it.
    const empList = await empSvc.goals.list(w.reviewId);
    expect('managerScore' in empList[0]!).toBe(false);
    const mgrList = await mgrSvc.goals.list(w.reviewId);
    expect(mgrList[0]?.managerScore).toBe('4.00');

    // Review self_submitted, employee puts -> 409 review_status_invalid.
    await setReviewStatus(w, 'self_submitted');
    const rev3 = await empSvc.reviews.get(w.reviewId);
    await expectError(
      () =>
        empSvc.goals.put(w.reviewId, {
          expectedVersion: rev3.version,
          goals: [
            { id: empPut[0]!.id, title: 'Ship intake form', status: 'agreed', weight: 60 },
            { id: empPut[1]!.id, title: 'Mentor', status: 'proposed', weight: 30 },
          ],
        }),
      409,
      { code: 'review_status_invalid' },
    );

    // Template with goalsEnabled false -> 400.
    await setCycleSpec(w, { ...SPEC, goalsEnabled: false });
    await expectError(
      () =>
        mgrSvc.goals.put(w.reviewId, {
          expectedVersion: rev3.version,
          goals: [],
        }),
      400,
      { message: "Goals are turned off in this review's template." },
    );
  });
});
