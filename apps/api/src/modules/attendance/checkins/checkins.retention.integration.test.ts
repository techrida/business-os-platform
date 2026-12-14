// P7 H18 check-in retention integration tests: old photo bytes and coordinates are removed on the work-date clock.
import 'reflect-metadata';

import { attendanceCheckins, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { expect, afterAll, beforeAll, beforeEach, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import type { DocumentsService } from '../../../platform/documents/documents.service';
import {
  CheckinLocationRetentionHandler,
  CheckinPhotoRetentionHandler,
} from './checkins.retention';
import { checkinsWorld, type CheckinsWorld } from './test/checkins-world';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: CheckinsWorld;

beforeAll(async () => {
  world = await checkinsWorld();
});

beforeEach(async () => {
  await world.reset(world.scopeA1);
});

afterAll(async () => {
  await world?.close();
});

it('T1 the photo handler deletes the bytes and marks the check-in purged', async () => {
  const old = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    workDate: '2026-08-01',
    photoStatus: 'clean',
  });
  const current = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    direction: 'out',
    workDate: '2026-12-01',
    photoStatus: 'clean',
  });
  const oldDocument = await world.insertDocument('attendance_checkin', old.id, 'clean');
  const currentDocument = await world.insertDocument('attendance_checkin', current.id, 'clean');
  await withTx(world.db, world.scopeA1, systemActor('test'), async (tx) => {
    await tx
      .update(attendanceCheckins)
      .set({ photoDocumentId: oldDocument })
      .where(scoped(world.scopeA1).where(attendanceCheckins, eq(attendanceCheckins.id, old.id)));
    await tx
      .update(attendanceCheckins)
      .set({ photoDocumentId: currentDocument })
      .where(
        scoped(world.scopeA1).where(attendanceCheckins, eq(attendanceCheckins.id, current.id)),
      );
  });

  const purgeBytes = vi.fn().mockResolvedValue(true);
  const documents = { purgeBytes } as unknown as DocumentsService;
  const handler = new CheckinPhotoRetentionHandler(documents);
  const purge = () =>
    withTx(world.db, world.scopeA1, systemActor('test'), (tx) =>
      handler.purge(tx, world.scopeA1, '2026-09-07'),
    );
  expect(await purge()).toBe(1);
  expect(purgeBytes).toHaveBeenCalledTimes(1);
  expect(purgeBytes.mock.calls[0]?.[2]).toBe(oldDocument);

  const { rows } = await world.ownerPool.query<{
    id: string;
    photo_status: string;
    photo_document_id: string | null;
  }>(
    `SELECT id, photo_status, photo_document_id FROM app.attendance_checkins
      WHERE id = ANY($1::uuid[]) ORDER BY work_date`,
    [[old.id, current.id]],
  );
  expect(rows[0]).toMatchObject({
    id: old.id,
    photo_status: 'purged',
    photo_document_id: oldDocument,
  });
  expect(rows[1]).toMatchObject({
    id: current.id,
    photo_status: 'clean',
    photo_document_id: currentDocument,
  });
  expect(await purge()).toBe(0);
});

it('T2 the location handler clears the coordinates', async () => {
  const old = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    workDate: '2026-08-01',
  });
  const current = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    direction: 'out',
    workDate: '2026-12-01',
  });
  const handler = new CheckinLocationRetentionHandler();
  const purge = () =>
    withTx(world.db, world.scopeA1, systemActor('test'), (tx) =>
      handler.purge(tx, world.scopeA1, '2026-09-07'),
    );

  expect(await purge()).toBe(1);
  expect(await purge()).toBe(0);
  const { rows } = await world.ownerPool.query<{
    id: string;
    latitude: string | null;
    longitude: string | null;
    accuracy_m: string | null;
    location_status: string;
  }>(
    `SELECT id, latitude, longitude, accuracy_m, location_status FROM app.attendance_checkins
      WHERE id = ANY($1::uuid[]) ORDER BY work_date`,
    [[old.id, current.id]],
  );
  expect(rows[0]).toMatchObject({
    id: old.id,
    latitude: null,
    longitude: null,
    accuracy_m: null,
    location_status: 'purged',
  });
  expect(rows[1]).toMatchObject({
    id: current.id,
    latitude: '27.717200',
    longitude: '85.324000',
    accuracy_m: '12.00',
    location_status: 'captured',
  });
});
