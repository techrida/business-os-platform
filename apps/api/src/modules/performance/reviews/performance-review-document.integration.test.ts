import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { runAsTestCaller } from '../../../testing/request-context.test-helpers';
import {
  buildServices,
  closeReviewWorld,
  createReviewWorld,
  DAY7,
  fakeCaller,
  HR,
  makePrincipal,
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

function asUser<T>(
  userId: string,
  grants: Map<string, 'own' | 'all'>,
  fn: () => Promise<T>,
): Promise<T> {
  return runAsTestCaller(`it-review-doc-${userId}`, makePrincipal(w, userId, grants), fn);
}

describe('performance review document policy integration', () => {
  it('O1 the attachment owner names readers and writers, and closes at moderation', async () => {
    await setReviewStatus(w, 'manager_submitted');
    const mgrSvc = buildServices(w, fakeCaller(w, w.users.mgr, OWN), DAY7);
    await mgrSvc.parts.invite(w.reviewId, { projectId: w.projectP1 });

    const { policy } = mgrSvc;

    expect(await asUser(w.users.emp, OWN, () => policy.resource(w.scopeA, w.reviewId))).toEqual({
      tenantId: w.scopeA.tenantId,
      organizationId: w.scopeA.organizationId,
      ownerUserId: w.users.emp,
    });
    expect(await asUser(w.users.mgr, OWN, () => policy.resource(w.scopeA, w.reviewId))).toEqual({
      tenantId: w.scopeA.tenantId,
      organizationId: w.scopeA.organizationId,
      ownerUserId: w.users.mgr,
    });
    expect(await asUser(w.users.pm, OWN, () => policy.resource(w.scopeA, w.reviewId))).toEqual({
      tenantId: w.scopeA.tenantId,
      organizationId: w.scopeA.organizationId,
      ownerUserId: w.users.emp,
    });
    expect(await asUser(w.users.hr, HR, () => policy.resource(w.scopeA, w.reviewId))).toEqual({
      tenantId: w.scopeA.tenantId,
      organizationId: w.scopeA.organizationId,
      ownerUserId: w.users.emp,
    });
    expect(await asUser(w.users.other, OWN, () => policy.resource(w.scopeA, w.reviewId))).toEqual({
      tenantId: w.scopeA.tenantId,
      organizationId: w.scopeA.organizationId,
      ownerUserId: w.users.emp,
    });

    expect(await asUser(w.users.emp, OWN, () => policy.uploadGrants(w.scopeA, w.reviewId))).toEqual(
      [
        {
          action: 'performance.respond',
          ref: {
            tenantId: w.scopeA.tenantId,
            organizationId: w.scopeA.organizationId,
            ownerUserId: w.users.emp,
          },
        },
      ],
    );
    expect(await asUser(w.users.mgr, OWN, () => policy.uploadGrants(w.scopeA, w.reviewId))).toEqual(
      [
        {
          action: 'performance.respond',
          ref: {
            tenantId: w.scopeA.tenantId,
            organizationId: w.scopeA.organizationId,
            ownerUserId: w.users.mgr,
          },
        },
      ],
    );
    expect(await asUser(w.users.pm, OWN, () => policy.uploadGrants(w.scopeA, w.reviewId))).toEqual([
      {
        action: 'performance.respond',
        ref: {
          tenantId: w.scopeA.tenantId,
          organizationId: w.scopeA.organizationId,
          ownerUserId: w.users.emp,
        },
      },
    ]);

    expect(await asUser(w.users.emp, OWN, () => policy.canAttach(w.scopeA, w.reviewId))).toBe(true);

    await setReviewStatus(w, 'moderated');
    expect(await asUser(w.users.emp, OWN, () => policy.canAttach(w.scopeA, w.reviewId))).toBe(
      false,
    );
  });
});
