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

async function expectCode(run: () => Promise<unknown>, status: number, code: string) {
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
  expect(caught?.body).toMatchObject({ code });
}

describe('review invite integration', () => {
  it('W8 the invitation goes to the project manager of a project the employee worked on', async () => {
    await setReviewStatus(w, 'self_submitted');
    const mgrSvc = buildServices(w, fakeCaller(w, w.users.mgr, OWN), DAY7);
    const empSvc = buildServices(w, fakeCaller(w, w.users.emp, OWN), DAY7);

    const opts = await mgrSvc.parts.projectOptions(w.reviewId);
    expect(opts).toHaveLength(1);
    expect(opts[0]).toMatchObject({
      projectId: w.projectP1,
      invited: false,
      projectManager: { id: w.emps.pm },
    });

    const invited = await mgrSvc.parts.invite(w.reviewId, { projectId: w.projectP1 });
    expect(invited.parts).toHaveLength(1);
    expect(invited.parts[0]).toMatchObject({
      partKind: 'pm_feedback',
      status: 'draft',
      projectId: w.projectP1,
      author: { id: w.emps.pm },
    });

    const rows1 = await mgrSvc.notifyRows();
    expect(rows1).toHaveLength(1);
    expect(rows1[0]?.userId).toBe(w.users.pm);
    expect(rows1[0]?.dedupeKey.startsWith('performance.pm_invited:')).toBe(true);

    // Second invite of the same project is a no-op (no second part, no second bell row).
    const again = await mgrSvc.parts.invite(w.reviewId, { projectId: w.projectP1 });
    expect(again.parts).toHaveLength(1);
    expect(await mgrSvc.notifyRows()).toHaveLength(1);

    await expectCode(
      () => mgrSvc.parts.invite(w.reviewId, { projectId: w.projectP2 }),
      409,
      'not_project_manager_of_employee',
    );
    await expectCode(
      () => mgrSvc.parts.invite(w.reviewId, { projectId: w.projectP3 }),
      409,
      'not_project_manager_of_employee',
    );
    await expectCode(
      () => empSvc.parts.invite(w.reviewId, { projectId: w.projectP1 }),
      409,
      'review_part_not_writable',
    );

    await setReviewStatus(w, 'moderated');
    await expectCode(
      () => mgrSvc.parts.invite(w.reviewId, { projectId: w.projectP1 }),
      409,
      'review_status_invalid',
    );
  });
});
