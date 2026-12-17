import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  buildServices,
  closeReviewWorld,
  createReviewWorld,
  DAY11,
  DAY7,
  fakeCaller,
  makePrincipal,
  OWN,
  type ReviewWorld,
} from './reviews/test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: ReviewWorld;

beforeAll(async () => {
  w = await createReviewWorld();
});

afterAll(async () => {
  await closeReviewWorld(w);
});

describe('performance my-work tile integration', () => {
  it('W13 the tile counts what waits for me', async () => {
    const empSvc = buildServices(w, fakeCaller(w, w.users.emp, OWN), DAY7);
    const mgrSvc = buildServices(w, fakeCaller(w, w.users.mgr, OWN), DAY11);
    const pmSvc = buildServices(w, fakeCaller(w, w.users.pm, OWN), DAY7);

    await mgrSvc.parts.invite(w.reviewId, { projectId: w.projectP1 });

    const empTile = await empSvc.tile.summaryFor(makePrincipal(w, w.users.emp, OWN), w.emps.emp);
    expect(empTile).toEqual({
      key: 'performance',
      title: 'Performance',
      headline: '1 to do',
      lines: ['Your self-review is waiting'],
      links: [{ label: 'My reviews', href: '/performance' }],
    });

    const mgrTile = await mgrSvc.tile.summaryFor(makePrincipal(w, w.users.mgr, OWN), w.emps.mgr);
    expect(mgrTile).toEqual({
      key: 'performance',
      title: 'Performance',
      headline: '1 to do',
      lines: ['1 manager evaluation is waiting'],
      links: [{ label: 'My reviews', href: '/performance' }],
    });

    const pmTile = await pmSvc.tile.summaryFor(makePrincipal(w, w.users.pm, OWN), w.emps.pm);
    expect(pmTile).toEqual({
      key: 'performance',
      title: 'Performance',
      headline: '1 to do',
      lines: ['1 feedback request is waiting'],
      links: [{ label: 'My reviews', href: '/performance' }],
    });

    const noRead = await empSvc.tile.summaryFor(
      makePrincipal(w, w.users.emp, new Map()),
      w.emps.emp,
    );
    expect(noRead).toBeNull();

    const noEmployee = await empSvc.tile.summaryFor(makePrincipal(w, w.users.emp, OWN), null);
    expect(noEmployee).toBeNull();
  });
});
