import 'reflect-metadata';

import { PerformanceReviewDtoSchema } from '@bos/contracts';
import { HttpException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  buildServices,
  closeReviewWorld,
  createReviewWorld,
  DAY11,
  DAY7,
  fakeCaller,
  HR,
  OWN,
  setReviewStatus,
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

async function expectHttp(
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
  expect(caught).toBeDefined();
  expect(caught?.status).toBe(status);
  if (expected.code !== undefined) {
    expect(caught?.body).toMatchObject({ code: expected.code });
  }
  if (expected.message !== undefined) {
    if (typeof caught?.body === 'string') {
      expect(caught.body).toBe(expected.message);
    } else {
      expect(caught?.body).toMatchObject({ message: expected.message });
    }
  }
}

describe('review parts integration', () => {
  it('W1 the employee writes and submits the self-review', async () => {
    const { parts } = buildServices(w, fakeCaller(w, w.users.emp, OWN), DAY7);

    const v1 = PerformanceReviewDtoSchema.parse(
      await parts.save(w.reviewId, 'self', {
        answers: { overall_rating: { rating: 4, text: null } },
      }),
    );
    expect(v1.parts).toHaveLength(1);
    expect(v1.parts[0]).toMatchObject({ partKind: 'self', status: 'draft', version: 1 });

    const v2 = PerformanceReviewDtoSchema.parse(
      await parts.save(w.reviewId, 'self', {
        expectedVersion: 1,
        answers: {
          overall_rating: { rating: 4, text: null },
          highlights: { rating: null, text: 'Shipped intake form' },
        },
      }),
    );
    expect(v2.parts[0]).toMatchObject({ partKind: 'self', status: 'draft', version: 2 });

    const submitted = PerformanceReviewDtoSchema.parse(
      await parts.submit(w.reviewId, 'self', { expectedVersion: 2 }),
    );
    expect(submitted.status).toBe('self_submitted');
    expect(submitted.version).toBe(v2.version + 1);
    expect(submitted.parts[0]).toMatchObject({ partKind: 'self', status: 'submitted' });
    expect(submitted.parts[0]?.submittedAt).not.toBeNull();
  });

  it('W2 submit refuses a missing required answer', async () => {
    const world = await createReviewWorld();
    try {
      const { parts, reviews } = buildServices(world, fakeCaller(world, world.users.emp, OWN), DAY7);
      await parts.save(world.reviewId, 'self', {
        answers: { overall_rating: { rating: 4, text: null } },
      });
      await expectHttp(
        () => parts.submit(world.reviewId, 'self', { expectedVersion: 1 }),
        409,
        { code: 'review_answers_incomplete' },
      );
      const after = await reviews.get(world.reviewId);
      expect(after.parts[0]?.status).toBe('draft');
    } finally {
      await closeReviewWorld(world);
    }
  });

  it('W3 answers are checked against the template', async () => {
    const world = await createReviewWorld();
    try {
      const { parts } = buildServices(world, fakeCaller(world, world.users.emp, OWN), DAY7);
      await expectHttp(
        () =>
          parts.save(world.reviewId, 'self', {
            answers: { nope: { rating: null, text: 'x' } },
          }),
        400,
        { code: 'bad_request', message: 'Answer for an unknown question: nope' },
      );
      await expectHttp(
        () =>
          parts.save(world.reviewId, 'self', {
            answers: { overall_rating: { rating: 6, text: null } },
          }),
        400,
        { code: 'bad_request', message: 'Overall rating: choose a rating from 1 to 5' },
      );
      await expectHttp(
        () =>
          parts.save(world.reviewId, 'self', {
            answers: { collaboration: { rating: null, text: 'Great' } },
          }),
        400,
        { code: 'bad_request', message: 'Answer for an unknown question: collaboration' },
      );
    } finally {
      await closeReviewWorld(world);
    }
  });

  it('W4 who may write which part when', async () => {
    const world = await createReviewWorld();
    try {
      const empParts = buildServices(world, fakeCaller(world, world.users.emp, OWN), DAY7).parts;
      const mgrDay7 = buildServices(world, fakeCaller(world, world.users.mgr, OWN), DAY7).parts;
      const mgrDay11 = buildServices(world, fakeCaller(world, world.users.mgr, OWN), DAY11).parts;
      const curParts = buildServices(world, fakeCaller(world, world.users.cur, OWN), DAY7).parts;
      const hrParts = buildServices(world, fakeCaller(world, world.users.hr, HR), DAY7).parts;

      // (a) mgr saves self
      await expectHttp(
        () => mgrDay7.save(world.reviewId, 'self', { answers: {} }),
        409,
        { code: 'review_part_not_writable' },
      );
      // (b) emp saves manager
      await expectHttp(
        () => empParts.save(world.reviewId, 'manager', { answers: {} }),
        409,
        { code: 'review_part_not_writable' },
      );
      // (f) emp saves addendum
      await expectHttp(
        () => empParts.save(world.reviewId, 'addendum', { answers: {} }),
        409,
        { code: 'review_part_not_writable' },
      );
      // (g) hr saves self
      await expectHttp(
        () => hrParts.save(world.reviewId, 'self', { answers: {} }),
        409,
        { code: 'review_part_not_writable' },
      );
      // (j) cur saves manager
      await expectHttp(
        () => curParts.save(world.reviewId, 'manager', { answers: {} }),
        409,
        { code: 'review_part_not_writable' },
      );

      // (h) mgr saves with managerRating 3.5, then 7 -> 3.50 then 400
      const savedMgr = await mgrDay7.save(world.reviewId, 'manager', {
        answers: {
          overall_rating: { rating: 4, text: null },
          highlights: { rating: null, text: 'Solid work' },
        },
        managerRating: 3.5,
      });
      expect(savedMgr.managerRating).toBe('3.50');
      await expectHttp(
        () =>
          mgrDay7.save(world.reviewId, 'manager', {
            expectedVersion: 1,
            answers: {
              overall_rating: { rating: 4, text: null },
              highlights: { rating: null, text: 'Solid work' },
            },
            managerRating: 7,
          }),
        400,
        { code: 'bad_request' },
      );

      // (i) mgr submits with managerRating null -> 409 review_answers_incomplete
      await mgrDay7.save(world.reviewId, 'manager', {
        expectedVersion: 1,
        answers: {
          overall_rating: { rating: 4, text: null },
          highlights: { rating: null, text: 'Solid work' },
        },
        managerRating: null,
      });
      await expectHttp(
        () => mgrDay11.submit(world.reviewId, 'manager', { expectedVersion: 2 }),
        409,
        { code: 'review_answers_incomplete' },
      );

      // (c) mgr submits saved manager part with rating while not_started at DAY7 -> manager-timing message
      await mgrDay7.save(world.reviewId, 'manager', {
        expectedVersion: 2,
        answers: {
          overall_rating: { rating: 4, text: null },
          highlights: { rating: null, text: 'Solid work' },
        },
        managerRating: 3.5,
      });
      await expectHttp(
        () => mgrDay7.submit(world.reviewId, 'manager', { expectedVersion: 3 }),
        409,
        {
          code: 'review_part_not_writable',
          message:
            'The manager evaluation can be submitted once the self-review is submitted or its due date has passed.',
        },
      );

      // (d) the same at DAY11 -> review manager_submitted
      const afterMgrSubmit = await mgrDay11.submit(world.reviewId, 'manager', { expectedVersion: 3 });
      expect(afterMgrSubmit.status).toBe('manager_submitted');

      // (e) emp saves self after (d) -> 409 review_part_not_writable
      await expectHttp(
        () => empParts.save(world.reviewId, 'self', { answers: {} }),
        409,
        { code: 'review_part_not_writable' },
      );
    } finally {
      await closeReviewWorld(world);
    }
  });

  it('W5 a review with no manager is evaluated by HR', async () => {
    const world = await createReviewWorld();
    try {
      await setReviewStatus(world, 'self_submitted', null);
      const hrParts = buildServices(world, fakeCaller(world, world.users.hr, HR), DAY7).parts;
      const otherParts = buildServices(world, fakeCaller(world, world.users.other, OWN), DAY7).parts;

      await expectHttp(
        () => otherParts.save(world.reviewId, 'manager', { answers: {} }),
        404,
        { code: 'not_found' },
      );

      const saved = await hrParts.save(world.reviewId, 'manager', {
        answers: {
          overall_rating: { rating: 4, text: null },
          highlights: { rating: null, text: 'Good work' },
        },
        managerRating: 4,
      });
      const submitted = await hrParts.submit(world.reviewId, 'manager', {
        expectedVersion: saved.parts[0]!.version,
      });
      expect(submitted.status).toBe('manager_submitted');
      expect(submitted.parts[0]?.author.id).toBe(world.emps.hr);
    } finally {
      await closeReviewWorld(world);
    }
  });

  it('W6 stale versions are refused', async () => {
    const world = await createReviewWorld();
    try {
      const { parts } = buildServices(world, fakeCaller(world, world.users.emp, OWN), DAY7);
      await parts.save(world.reviewId, 'self', {
        answers: { overall_rating: { rating: 4, text: null } },
      });
      await parts.save(world.reviewId, 'self', {
        expectedVersion: 1,
        answers: { overall_rating: { rating: 5, text: null } },
      });

      const staleMsg = 'This record was changed by someone else; reload it and try again';
      await expectHttp(
        () =>
          parts.save(world.reviewId, 'self', {
            expectedVersion: 1,
            answers: { overall_rating: { rating: 3, text: null } },
          }),
        409,
        { message: staleMsg },
      );
      await expectHttp(
        () =>
          parts.save(world.reviewId, 'self', {
            answers: { overall_rating: { rating: 3, text: null } },
          }),
        409,
        { message: staleMsg },
      );
    } finally {
      await closeReviewWorld(world);
    }
  });

  it('W9 the project manager writes and submits feedback without changing the review', async () => {
    const world = await createReviewWorld();
    try {
      await setReviewStatus(world, 'self_submitted');
      const mgrParts = buildServices(world, fakeCaller(world, world.users.mgr, OWN), DAY7).parts;
      const pmParts = buildServices(world, fakeCaller(world, world.users.pm, OWN), DAY7).parts;

      await mgrParts.invite(world.reviewId, { projectId: world.projectP1 });

      await expectHttp(
        () =>
          pmParts.save(world.reviewId, 'pm_feedback', {
            answers: { collaboration: { rating: null, text: 'Great' } },
          }),
        400,
        { code: 'bad_request', message: 'Choose the project of this feedback.' },
      );

      await expectHttp(
        () =>
          pmParts.save(world.reviewId, 'pm_feedback', {
            projectId: world.projectP2,
            answers: { collaboration: { rating: null, text: 'Great' } },
          }),
        409,
        {
          code: 'review_part_not_writable',
          message: 'You have not been asked for feedback on this project.',
        },
      );

      const saved = await pmParts.save(world.reviewId, 'pm_feedback', {
        expectedVersion: 1,
        projectId: world.projectP1,
        answers: { collaboration: { rating: null, text: 'Collaborative and thorough' } },
      });
      const pmPart = saved.parts.find((p) => p.partKind === 'pm_feedback');
      expect(pmPart).toBeDefined();

      const submitted = await pmParts.submit(world.reviewId, 'pm_feedback', {
        expectedVersion: pmPart!.version,
        projectId: world.projectP1,
      });
      expect(submitted.status).toBe('self_submitted');
      expect(submitted.parts.find((p) => p.partKind === 'pm_feedback')?.status).toBe('submitted');
    } finally {
      await closeReviewWorld(world);
    }
  });
});
