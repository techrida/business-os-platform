// P7 H18 My Work tile integration test: today's own check-in headline, and no tile when check-in is off.
import 'reflect-metadata';

import { expect, afterAll, beforeAll, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { consentTextSha256 } from './checkins/checkins.rules';
import { checkinsWorld, type CheckinsWorld } from './checkins/test/checkins-world';
import { AttendanceTileProvider } from './attendance.my-work';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: CheckinsWorld;

beforeAll(async () => {
  world = await checkinsWorld();
});

afterAll(async () => {
  await world?.close();
});

it('Y1 the tile shows the check-in state, or nothing when off', async () => {
  const self = world.principalOf('sales', world.users.self);
  let active = self;
  const caller = {
    current: () => ({
      scope: { tenantId: active.tenantId, organizationId: active.organizationId },
      actor: { kind: 'user' as const, id: active.userId, correlationId: 'it-checkins' },
      principal: active,
    }),
  };
  const provider = new AttendanceTileProvider(
    world.db,
    caller as never,
    world.consent,
    world.checkins,
    () => world.clock.now,
  );
  const summary = (principal: Principal, employeeId: string | null) =>
    world.asCaller(principal, async () => {
      active = principal;
      return provider.summaryFor(principal, employeeId);
    });

  const empty = await summary(self, world.employees.e1);
  expect(empty).toMatchObject({
    key: 'attendance',
    title: 'Attendance',
    headline: 'Not checked in',
    lines: [],
    links: [{ label: 'Check in', href: '/attendance/check-in' }],
  });

  const consent = await world.asCaller(self, () => world.consent.state());
  await world.asCaller(self, () =>
    world.consent.accept({
      consentVersion: consent.consentVersion!,
      textSha256: consentTextSha256('Terms v1'),
    }),
  );
  await world.asCaller(self, () => world.checkins.create(world.body('in'), 'y1-in'));
  expect((await summary(self, world.employees.e1))?.headline).toBe('Checked in at 09:00');
  expect((await summary(self, world.employees.e1))?.links).toEqual([
    { label: 'Check out', href: '/attendance/check-in' },
  ]);

  world.clock.now = new Date('2026-12-07T12:15:00.000Z');
  await world.asCaller(self, () => world.checkins.create(world.body('out'), 'y1-out'));
  expect((await summary(self, world.employees.e1))?.headline).toBe('Checked out at 18:00');

  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', '');
  expect(await summary(self, world.employees.e1)).toBeNull();
  expect(await summary(self, null)).toBeNull();
});
