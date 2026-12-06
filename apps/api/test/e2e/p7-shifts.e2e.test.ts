// The shift routes over the wire (P7 unit H19): the real AppModule, guards and services on Postgres. A shift is created,
// assigned to everyone and edited as the Founder; Sales reads shifts but cannot manage them.
// Seeds its own tenant, as step-up.e2e.test.ts does, so the rows touch no other suite.
// Run with: pnpm --filter @bos/api test:e2e test/e2e/p7-shifts.e2e.test.ts
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ErrorBodySchema, ShiftAssignmentDtoSchema, ShiftDtoSchema } from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
  type PersonaKey,
} from './support/fixtures';

const e2e = inject('e2e');

let t: TestApp;
let clamd: FakeClamd;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-shifts-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-shifts');
  // AppModule reads these when it is imported; nothing here sends mail or scans a file.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-shifts.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-shifts-docs-link-secret-0123456789abcdef',
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
  });
  t = await startApp();
});

afterAll(async () => {
  await t?.close();
  await clamd?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
});

async function auth(key: PersonaKey): Promise<string> {
  const persona = world.personas[key];
  return `Bearer ${await t.token(staff, { userId: persona.sub, roles: persona.tokenRoles })}`;
}

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

const day = (name: string) => ({
  name,
  startTime: '09:00',
  endTime: '17:00',
  breakMinutes: 30,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  overtimeAfterMinutes: null,
});

describe('shift routes', () => {
  it('X1 the routes exist: create a shift, assign it to everyone, edit it', async () => {
    const founder = await auth('founder');
    const created = await t
      .http()
      .post('/v1/attendance/shifts')
      .set('authorization', founder)
      .send(day(`E2E ${randomUUID().slice(0, 6)}`));
    expect(created.status, show(created)).toBe(201);
    const shift = ShiftDtoSchema.parse(created.body);

    const listed = await t.http().get('/v1/attendance/shifts').set('authorization', founder);
    expect(listed.status, show(listed)).toBe(200);
    expect((listed.body as { id: string }[]).map((s) => s.id)).toContain(shift.id);

    const assigned = await t
      .http()
      .post('/v1/attendance/shift-assignments')
      .set('authorization', founder)
      .send({
        shiftId: shift.id,
        weekdays: [3],
        effectiveFrom: '2089-01-05',
        effectiveTo: '2089-01-05',
      });
    expect(assigned.status, show(assigned)).toBe(201);
    const assignment = ShiftAssignmentDtoSchema.parse(assigned.body);
    expect(assignment.employee).toBeNull();

    const edited = await t
      .http()
      .patch(`/v1/attendance/shift-assignments/${assignment.id}`)
      .set('authorization', founder)
      .send({ expectedVersion: 1, assignment: { weekdays: [3, 4] } });
    expect(edited.status, show(edited)).toBe(200);
    expect(ShiftAssignmentDtoSchema.parse(edited.body).weekdays).toEqual([3, 4]);
  });

  it('X2 reading shifts needs attendance.read; managing needs attendance.config.manage', async () => {
    const sales = await auth('sales');
    const read = await t.http().get('/v1/attendance/shifts').set('authorization', sales);
    expect(read.status, show(read)).toBe(200);

    const write = await t
      .http()
      .post('/v1/attendance/shifts')
      .set('authorization', sales)
      .send(day('Denied'));
    expect(write.status, show(write)).toBe(403);
    expect(ErrorBodySchema.parse(write.body).error.code).toBe('forbidden');

    const assignments = await t
      .http()
      .get('/v1/attendance/shift-assignments')
      .set('authorization', sales);
    expect(assignments.status, show(assignments)).toBe(403);

    const anonymous = await t.http().get('/v1/attendance/shifts');
    expect(anonymous.status, show(anonymous)).toBe(401);
  });
});
