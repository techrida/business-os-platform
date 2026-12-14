// P7 H18 check-in integration tests: server time, policy, idempotency, RLS and recalculation queue on Postgres.
import 'reflect-metadata';

import { expect, afterAll, beforeAll, beforeEach, it, vi } from 'vitest';

import { consentTextSha256 } from './checkins.rules';
import { checkinsWorld, type CheckinsWorld } from './test/checkins-world';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: CheckinsWorld;

beforeAll(async () => {
  world = await checkinsWorld();
});

beforeEach(async () => {
  await world.reset(world.scopeA1);
  world.clock.now = new Date('2026-12-07T03:15:00.000Z');
  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', 'Terms v1');
  await world.setSetting(world.scopeA1, 'people.attendance.checkin_policy', {
    photoRequired: true,
    locationRequired: true,
  });
  await world.setSetting(world.scopeA1, 'people.retention.checkin_photo', 3);
  await world.setSetting(world.scopeA1, 'people.retention.checkin_location', 3);
});

afterAll(async () => {
  await world?.close();
});

async function expectConflict(run: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await run();
    throw new Error(`expected 409 ${code}`);
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    expect(e.getStatus?.()).toBe(409);
    expect(e.getResponse?.().code).toBe(code);
  }
}

async function expectNotFound(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
    throw new Error('expected 404 not_found');
  } catch (error) {
    const e = error as { getStatus?: () => number };
    expect(e.getStatus?.()).toBe(404);
  }
}

async function acceptSelf(): Promise<void> {
  const self = world.principalOf('sales', world.users.self);
  const state = await world.asCaller(self, () => world.consent.state());
  await world.asCaller(self, () =>
    world.consent.accept({
      consentVersion: state.consentVersion!,
      textSha256: consentTextSha256('Terms v1'),
    }),
  );
}

it('W1 check-in is refused until consent; the server time is the time', async () => {
  const self = world.principalOf('sales', world.users.self);
  await expectConflict(
    () => world.asCaller(self, () => world.checkins.create(world.body('in'), 'k1')),
    'consent_required',
  );
  await acceptSelf();
  const body = { ...world.body('in'), clientTime: '2026-12-06T03:15:00.000Z' };
  const created = await world.asCaller(self, () => world.checkins.create(body, 'k2'));
  expect(created).toMatchObject({
    direction: 'in',
    serverTime: '2026-12-07T03:15:00.000Z',
    workDate: '2026-12-07',
    locationStatus: 'captured',
    latitude: 27.7172,
    photoStatus: 'pending',
  });
  const { rows } = await world.ownerPool.query<{ client_time: Date }>(
    'SELECT client_time FROM app.attendance_checkins WHERE id = $1',
    [created.id],
  );
  expect(rows[0]?.client_time.toISOString()).toBe(body.clientTime);
});

it('W2 direction rules over one Kathmandu day', async () => {
  await acceptSelf();
  const self = world.principalOf('sales', world.users.self);
  const first = await world.asCaller(self, () =>
    world.checkins.create(world.body('in'), 'w2-in-1'),
  );
  expect(first.direction).toBe('in');
  await expectConflict(
    () => world.asCaller(self, () => world.checkins.create(world.body('in'), 'w2-in-duplicate')),
    'already_checked_in',
  );
  world.clock.now = new Date(world.clock.now.getTime() + 1000);
  expect(
    (await world.asCaller(self, () => world.checkins.create(world.body('out'), 'w2-out-1')))
      .direction,
  ).toBe('out');
  await expectConflict(
    () => world.asCaller(self, () => world.checkins.create(world.body('out'), 'w2-out-duplicate')),
    'not_checked_in',
  );
  world.clock.now = new Date(world.clock.now.getTime() + 1000);
  expect(
    (await world.asCaller(self, () => world.checkins.create(world.body('in'), 'w2-in-2')))
      .direction,
  ).toBe('in');
  world.clock.now = new Date('2026-12-07T18:20:00.000Z');
  await expectConflict(
    () => world.asCaller(self, () => world.checkins.create(world.body('out'), 'w2-next-day-out')),
    'not_checked_in',
  );
});

it('W3 location refused: refused when required, recorded as denied when not', async () => {
  await acceptSelf();
  const self = world.principalOf('sales', world.users.self);
  const denied = world.body('in', { status: 'denied' });
  await expectConflict(
    () => world.asCaller(self, () => world.checkins.create(denied, 'w3-required')),
    'location_required',
  );
  await world.setSetting(world.scopeA1, 'people.attendance.checkin_policy', {
    photoRequired: true,
    locationRequired: false,
  });
  const created = await world.asCaller(self, () => world.checkins.create(denied, 'w3-optional'));
  expect(created).toMatchObject({
    locationStatus: 'denied',
    latitude: null,
    longitude: null,
    accuracyM: null,
  });
});

it('W4 with empty retention periods only the time is recorded', async () => {
  await acceptSelf();
  await world.setSetting(world.scopeA1, 'people.retention.checkin_photo', null);
  await world.setSetting(world.scopeA1, 'people.retention.checkin_location', null);
  const self = world.principalOf('sales', world.users.self);
  const created = await world.asCaller(self, () =>
    world.checkins.create(world.body('in'), 'w4-time-only'),
  );
  expect(created).toMatchObject({ locationStatus: 'not_collected', photoStatus: 'not_collected' });
  expect(created).toMatchObject({ latitude: null, longitude: null, accuracyM: null });
  const today = await world.asCaller(self, () => world.checkins.today());
  expect(today).toMatchObject({ collectsPhoto: false, collectsLocation: false });
  const { rows } = await world.ownerPool.query<{ latitude: string | null }>(
    'SELECT latitude FROM app.attendance_checkins WHERE id = $1',
    [created.id],
  );
  expect(rows[0]?.latitude).toBeNull();
});

it('W5 photo is not asked for when the rules do not want one', async () => {
  await acceptSelf();
  await world.setSetting(world.scopeA1, 'people.attendance.checkin_policy', {
    photoRequired: false,
    locationRequired: true,
  });
  const self = world.principalOf('sales', world.users.self);
  const created = await world.asCaller(self, () =>
    world.checkins.create(world.body('in'), 'w5-no-photo'),
  );
  expect(created.photoStatus).toBe('not_collected');
  await expect(world.asCaller(self, () => world.checkins.today())).resolves.toMatchObject({
    collectsPhoto: false,
    collectsLocation: true,
  });
});

it('W6 the same idempotency key answers the first check-in', async () => {
  await acceptSelf();
  const self = world.principalOf('sales', world.users.self);
  const first = await world.asCaller(self, () =>
    world.checkins.create(world.body('in'), 'w6-same-key'),
  );
  const replay = await world.asCaller(self, () =>
    world.checkins.create(world.body('in'), 'w6-same-key'),
  );
  expect(replay).toEqual(first);
  const { rows } = await world.ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.attendance_checkins
      WHERE tenant_id = $1 AND organization_id = $2 AND employee_id = $3`,
    [world.scopeA1.tenantId, world.scopeA1.organizationId, world.employees.e1],
  );
  expect(rows[0]?.n).toBe(1);
});

it('W7 check-in disabled, no employee, and queueing', async () => {
  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', '');
  const self = world.principalOf('sales', world.users.self);
  await expectConflict(
    () => world.asCaller(self, () => world.checkins.create(world.body('in'), 'w7-disabled')),
    'checkin_disabled',
  );
  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', 'Terms v1');
  const noEmployee = world.principalOf('sales', world.users.noEmployee);
  await expectConflict(
    () =>
      world.asCaller(noEmployee, () => world.checkins.create(world.body('in'), 'w7-no-employee')),
    'no_employee_record',
  );
  await acceptSelf();
  const created = await world.asCaller(self, () =>
    world.checkins.create(world.body('in'), 'w7-success'),
  );
  const { rows } = await world.ownerPool.query<{
    employee_id: string;
    work_date: string;
    reason: string;
  }>(
    `SELECT employee_id, work_date::text AS work_date, reason FROM ops.attendance_recalc_queue
      WHERE tenant_id = $1 AND organization_id = $2 AND work_date = '2026-12-07'`,
    [world.scopeA1.tenantId, world.scopeA1.organizationId],
  );
  expect(created.employeeId).toBe(world.employees.e1);
  expect(rows).toContainEqual({
    employee_id: world.employees.e1,
    work_date: '2026-12-07',
    reason: 'checkin',
  });
});

it('W8 today reports state, last check-in and the collection flags', async () => {
  await acceptSelf();
  const self = world.principalOf('sales', world.users.self);
  await world.asCaller(self, () => world.checkins.create(world.body('in'), 'w8-in'));
  await expect(world.asCaller(self, () => world.checkins.today())).resolves.toMatchObject({
    workDate: '2026-12-07',
    state: 'checked_in',
    lastCheckin: { direction: 'in' },
    consent: { accepted: true },
    policy: { photoRequired: true, locationRequired: true },
    collectsPhoto: true,
    collectsLocation: true,
  });
});

it('W9 check-ins and photo mutations stay within the caller entity', async () => {
  await world.reset(world.scopeA2);
  await acceptSelf();
  const self = world.principalOf('sales', world.users.self);
  const a2 = world.principalOf('sales', world.users.a2);
  const a2Consent = await world.asCaller(a2, () => world.consent.state());
  await world.asCaller(a2, () =>
    world.consent.accept({
      consentVersion: a2Consent.consentVersion!,
      textSha256: consentTextSha256('Terms v1'),
    }),
  );

  const checkinA1 = await world.asCaller(self, () =>
    world.checkins.create(world.body('in'), 'w9-a1-checkin'),
  );
  const checkinA2 = await world.asCaller(a2, () =>
    world.checkins.create(world.body('in'), 'w9-a2-checkin'),
  );
  const todayA1 = await world.asCaller(self, () => world.checkins.today());
  const todayA2 = await world.asCaller(a2, () => world.checkins.today());
  expect(todayA1.lastCheckin?.id).toBe(checkinA1.id);
  expect(todayA2.lastCheckin?.id).toBe(checkinA2.id);
  expect(todayA1.lastCheckin?.id).not.toBe(checkinA2.id);
  expect(todayA2.lastCheckin?.id).not.toBe(checkinA1.id);

  const documentA1 = await world.insertDocument(
    'attendance_checkin',
    checkinA1.id,
    'clean',
    world.scopeA1,
  );
  const documentA2 = await world.insertDocument(
    'attendance_checkin',
    checkinA2.id,
    'clean',
    world.scopeA2,
  );
  await expectNotFound(() =>
    world.asCaller(a2, () => world.checkins.attachPhoto(checkinA1.id, { documentId: documentA1 })),
  );
  await expectNotFound(() =>
    world.asCaller(self, () =>
      world.checkins.attachPhoto(checkinA2.id, { documentId: documentA2 }),
    ),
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
