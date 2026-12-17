// P7 H18 daily photo step integration test: status reconciliation and one deduplicated notice per missing/failed photo.
import 'reflect-metadata';

import { attendanceCheckins, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { expect, afterAll, beforeAll, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { checkinPhotosStep } from './checkin-photos.step';
import { checkinsWorld, type CheckinsWorld } from './test/checkins-world';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: CheckinsWorld;

beforeAll(async () => {
  world = await checkinsWorld();
});

afterAll(async () => {
  await world?.close();
});

it('J1 the daily step marks missing photos and tells the employee', async () => {
  const a = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    workDate: '2026-12-06',
    photoStatus: 'pending',
  });
  const b = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    direction: 'out',
    workDate: '2026-12-07',
    photoStatus: 'pending',
  });
  const c = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    workDate: '2026-12-06',
    photoStatus: 'pending',
  });
  const d = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    direction: 'out',
    workDate: '2026-12-06',
    photoStatus: 'pending',
  });
  const cleanDocument = await world.insertDocument('attendance_checkin', c.id, 'clean');
  const infectedDocument = await world.insertDocument('attendance_checkin', d.id, 'infected');
  await withTx(world.db, world.scopeA1, systemActor('test'), async (tx) => {
    await tx
      .update(attendanceCheckins)
      .set({ photoDocumentId: cleanDocument })
      .where(scoped(world.scopeA1).where(attendanceCheckins, eq(attendanceCheckins.id, c.id)));
    await tx
      .update(attendanceCheckins)
      .set({ photoDocumentId: infectedDocument })
      .where(scoped(world.scopeA1).where(attendanceCheckins, eq(attendanceCheckins.id, d.id)));
  });

  const notify = { notifyUser: vi.fn().mockResolvedValue(undefined) } as unknown as NotifyService;
  const step = checkinPhotosStep(notify);
  const run = () =>
    withTx(world.db, world.scopeA1, systemActor('people.daily'), (tx) =>
      step.run(tx, world.scopeA1, '2026-12-07'),
    );
  expect(await run()).toBe(3);
  const { rows } = await world.ownerPool.query<{ id: string; photo_status: string }>(
    'SELECT id, photo_status FROM app.attendance_checkins WHERE id = ANY($1::uuid[])',
    [[a.id, b.id, c.id, d.id]],
  );
  const statuses = new Map(rows.map((row) => [row.id, row.photo_status]));
  expect(statuses).toEqual(
    new Map([
      [a.id, 'missing'],
      [b.id, 'pending'],
      [c.id, 'clean'],
      [d.id, 'infected'],
    ]),
  );
  expect(notify.notifyUser).toHaveBeenCalledTimes(2);
  const notices = vi.mocked(notify.notifyUser).mock.calls.map((call) => call[1]);
  expect(notices).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        userId: world.users.self,
        title: 'Check-in photo missing',
        link: '/attendance/check-in',
        dedupeKey: `people.checkin.photo_missing:${a.id}`,
        email: {
          template: 'people.checkin.photo_missing',
          vars: { linkPath: '/attendance/check-in' },
        },
      }),
      expect.objectContaining({
        userId: world.users.self,
        title: 'Check-in photo missing',
        link: '/attendance/check-in',
        dedupeKey: `people.checkin.photo_missing:${d.id}`,
        email: {
          template: 'people.checkin.photo_missing',
          vars: { linkPath: '/attendance/check-in' },
        },
      }),
    ]),
  );
  expect(await run()).toBe(0);
});
