// P7 H18 photo owner integration tests: the documents-kernel policy and same-owner attachment rules on Postgres.
import 'reflect-metadata';

import { IMAGE_MAX_BYTES, IMAGE_MIME } from '@bos/contracts';
import { expect, afterAll, beforeAll, beforeEach, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { ATTENDANCE_CHECKIN_OWNER_TYPE } from './checkin-photo.policy';
import { checkinsWorld, type CheckinsWorld } from './test/checkins-world';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: CheckinsWorld;

beforeAll(async () => {
  world = await checkinsWorld();
});

beforeEach(async () => {
  await world.setSetting(world.scopeA1, 'people.retention.checkin_photo', 3);
});

afterAll(async () => {
  await world?.close();
});

async function expectError(
  run: () => Promise<unknown>,
  status: number,
  code?: string,
): Promise<void> {
  try {
    await run();
    throw new Error(`expected HTTP ${status}`);
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    expect(e.getStatus?.()).toBe(status);
    if (code !== undefined) expect(e.getResponse?.().code).toBe(code);
  }
}

it('P1 the policy takes images up to 512 KiB on the check-in own owner type', () => {
  expect(world.policy.ownerType).toBe('attendance_checkin');
  expect(world.policy.ownerType).toBe(ATTENDANCE_CHECKIN_OWNER_TYPE);
  expect(world.policy.allowedMime).toEqual(IMAGE_MIME);
  expect(world.policy.maxBytes).toBe(524288);
  expect(world.policy.maxBytes).toBe(IMAGE_MAX_BYTES);
  expect(world.policy.uploadPermission).toBe('attendance.checkin');
  expect(world.policy.readPermission).toBe('attendance.location.read');
});

it('P2 canAttach only while the photo is pending and free', async () => {
  const pending = await world.insertCheckin(world.scopeA1, world.employees.e1);
  const notCollected = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    direction: 'out',
    locationStatus: 'not_collected',
    latitude: null,
    longitude: null,
    accuracyM: null,
    photoStatus: 'not_collected',
  });
  const self = world.principalOf('sales', world.users.self);
  expect(await world.asCaller(self, () => world.policy.canAttach(world.scopeA1, pending.id))).toBe(
    true,
  );
  expect(
    await world.asCaller(self, () => world.policy.canAttach(world.scopeA1, notCollected.id)),
  ).toBe(false);

  const documentId = await world.insertDocument(ATTENDANCE_CHECKIN_OWNER_TYPE, pending.id);
  const { rows } = await world.ownerPool.query<{ version_id: string }>(
    'SELECT id AS version_id FROM app.document_versions WHERE document_id = $1',
    [documentId],
  );
  expect(rows).toHaveLength(1);
  await world.asCaller(self, () => world.checkins.attachPhoto(pending.id, { documentId }));
  expect(await world.asCaller(self, () => world.policy.canAttach(world.scopeA1, pending.id))).toBe(
    false,
  );
  expect(
    await withTx(world.db, world.scopeA1, systemActor('test'), (tx) =>
      world.policy.canAttach(world.scopeA1, pending.id, tx, documentId),
    ),
  ).toBe(true);
});

it('P3 resource hides the check-in from everyone but self, HR and the founder', async () => {
  const row = await world.insertCheckin(world.scopeA1, world.employees.e1);
  const expected = {
    tenantId: world.scopeA1.tenantId,
    organizationId: world.scopeA1.organizationId,
    ownerUserId: world.users.self,
  };
  for (const key of ['self', 'hr', 'founder'] as const) {
    const role = key === 'self' ? 'sales' : key;
    const principal = world.principalOf(role, world.users[key]);
    await expect(
      world.asCaller(principal, () => world.policy.resource(world.scopeA1, row.id)),
    ).resolves.toEqual(expected);
  }
  for (const key of ['other', 'management', 'finance', 'manager'] as const) {
    const role = key === 'other' || key === 'manager' ? 'sales' : key;
    const principal = world.principalOf(role, world.users[key]);
    await expect(
      world.asCaller(principal, () => world.policy.resource(world.scopeA1, row.id)),
    ).resolves.toBeNull();
  }
});

it('P4 attach checks the owner, the document and the collection state', async () => {
  const self = world.principalOf('sales', world.users.self);
  const other = world.principalOf('sales', world.users.other);
  const checkin = await world.insertCheckin(world.scopeA1, world.employees.e1);
  const documentId = await world.insertDocument(ATTENDANCE_CHECKIN_OWNER_TYPE, checkin.id);
  const otherCheckin = await world.insertCheckin(world.scopeA1, world.employees.e1, {
    direction: 'out',
  });
  const wrongDocumentId = await world.insertDocument(
    ATTENDANCE_CHECKIN_OWNER_TYPE,
    otherCheckin.id,
  );

  await expectError(
    () => world.asCaller(other, () => world.checkins.attachPhoto(checkin.id, { documentId })),
    404,
  );
  await expectError(
    () =>
      world.asCaller(self, () =>
        world.checkins.attachPhoto(checkin.id, { documentId: wrongDocumentId }),
      ),
    404,
    'not_found',
  );
  await world.setSetting(world.scopeA1, 'people.retention.checkin_photo', null);
  await expectError(
    () => world.asCaller(self, () => world.checkins.attachPhoto(checkin.id, { documentId })),
    409,
    'photo_not_collected',
  );
  await world.setSetting(world.scopeA1, 'people.retention.checkin_photo', 3);
  const attached = await world.asCaller(self, () =>
    world.checkins.attachPhoto(checkin.id, { documentId }),
  );
  expect(attached).toMatchObject({ photoDocumentId: documentId, photoStatus: 'pending' });
  await expectError(
    () =>
      world.asCaller(self, () =>
        world.checkins.attachPhoto(checkin.id, { documentId: wrongDocumentId }),
      ),
    409,
    'conflict',
  );
});

it('P5 foreign-entity callers cannot resolve or attach another entity check-in photos', async () => {
  await world.reset(world.scopeA1);
  await world.reset(world.scopeA2);
  const checkinA1 = await world.insertCheckin(world.scopeA1, world.employees.e1);
  const checkinA2 = await world.insertCheckin(world.scopeA2, world.employees.e4);
  const documentA1 = await world.insertDocument(
    ATTENDANCE_CHECKIN_OWNER_TYPE,
    checkinA1.id,
    'clean',
    world.scopeA1,
  );
  const documentA2 = await world.insertDocument(
    ATTENDANCE_CHECKIN_OWNER_TYPE,
    checkinA2.id,
    'clean',
    world.scopeA2,
  );
  const self = world.principalOf('sales', world.users.self);
  const a2 = world.principalOf('sales', world.users.a2);

  await expect(
    world.asCaller(a2, () => world.policy.resource(world.scopeA1, checkinA1.id)),
  ).resolves.toBeNull();
  await expect(
    world.asCaller(self, () => world.policy.resource(world.scopeA2, checkinA2.id)),
  ).resolves.toBeNull();
  await expectError(
    () =>
      world.asCaller(a2, () =>
        world.checkins.attachPhoto(checkinA1.id, { documentId: documentA1 }),
      ),
    404,
    'not_found',
  );
  await expectError(
    () =>
      world.asCaller(self, () =>
        world.checkins.attachPhoto(checkinA2.id, { documentId: documentA2 }),
      ),
    404,
    'not_found',
  );

  const { rows } = await world.ownerPool.query<{
    id: string;
    photo_document_id: string | null;
    photo_status: string;
  }>(
    `SELECT id, photo_document_id, photo_status FROM app.attendance_checkins
      WHERE id = ANY($1::uuid[])`,
    [[checkinA1.id, checkinA2.id]],
  );
  expect(rows).toHaveLength(2);
  expect(
    rows.every((row) => row.photo_document_id === null && row.photo_status === 'pending'),
  ).toBe(true);
});
