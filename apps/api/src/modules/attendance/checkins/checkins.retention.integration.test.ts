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

it('T3 purging scope A1 leaves photos and location data in another entity and tenant intact', async () => {
  await world.reset(world.scopeA2);
  await world.reset(world.scopeB1);
  const rowsToProtect = [
    {
      scope: world.scopeA1,
      employeeId: world.employees.e1,
    },
    {
      scope: world.scopeA2,
      employeeId: world.employees.e4,
    },
    {
      scope: world.scopeB1,
      employeeId: world.employees.e5,
    },
  ];
  const seeded = [];
  for (const item of rowsToProtect) {
    const row = await world.insertCheckin(item.scope, item.employeeId, {
      workDate: '2026-08-01',
      photoStatus: 'clean',
    });
    const documentId = await world.insertDocument(
      'attendance_checkin',
      row.id,
      'clean',
      item.scope,
    );
    await withTx(world.db, item.scope, systemActor('test'), async (tx) => {
      await tx
        .update(attendanceCheckins)
        .set({ photoDocumentId: documentId })
        .where(scoped(item.scope).where(attendanceCheckins, eq(attendanceCheckins.id, row.id)));
    });
    seeded.push({ ...item, row, documentId });
  }

  const purgeBytes = vi.fn().mockResolvedValue(true);
  const photoHandler = new CheckinPhotoRetentionHandler({
    purgeBytes,
  } as unknown as DocumentsService);
  const locationHandler = new CheckinLocationRetentionHandler();
  const photoCount = await withTx(world.db, world.scopeA1, systemActor('test'), (tx) =>
    photoHandler.purge(tx, world.scopeA1, '2026-09-07'),
  );
  const locationCount = await withTx(world.db, world.scopeA1, systemActor('test'), (tx) =>
    locationHandler.purge(tx, world.scopeA1, '2026-09-07'),
  );
  expect(photoCount).toBe(1);
  expect(locationCount).toBe(1);
  expect(purgeBytes).toHaveBeenCalledTimes(1);
  expect(purgeBytes.mock.calls[0]?.[2]).toBe(seeded[0]?.documentId);

  const { rows: remaining } = await world.ownerPool.query<{
    id: string;
    latitude: string | null;
    longitude: string | null;
    accuracy_m: string | null;
    location_status: string;
    photo_status: string;
    photo_document_id: string | null;
  }>(
    `SELECT id, latitude, longitude, accuracy_m, location_status, photo_status, photo_document_id
      FROM app.attendance_checkins WHERE id = ANY($1::uuid[])`,
    [seeded.map((item) => item.row.id)],
  );
  const byId = new Map(remaining.map((row) => [row.id, row]));
  expect(byId.get(seeded[0]!.row.id)).toMatchObject({
    latitude: null,
    longitude: null,
    accuracy_m: null,
    location_status: 'purged',
    photo_status: 'purged',
    photo_document_id: seeded[0]!.documentId,
  });
  for (const item of seeded.slice(1)) {
    expect(byId.get(item.row.id)).toMatchObject({
      latitude: '27.717200',
      longitude: '85.324000',
      accuracy_m: '12.00',
      location_status: 'captured',
      photo_status: 'clean',
      photo_document_id: item.documentId,
    });
  }
});
