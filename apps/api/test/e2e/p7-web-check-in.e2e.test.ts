// Web check-in consent, location and selfie routes over the real AppModule (P7 unit H18, X1 and X2).
// The isolated staff org and fake scanner keep the scenario's settings, employee and document private to this suite.
// Run with: pnpm --filter @bos/api test:e2e test/e2e/p7-web-check-in.e2e.test.ts
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AttendanceCheckinDtoSchema,
  AttendanceConsentStateDtoSchema,
  AttendanceTodayDtoSchema,
  EmployeeDtoSchema,
  ErrorBodySchema,
} from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
  type PersonaKey,
} from './support/fixtures';

const e2e = inject('e2e');
const CONSENT_TEXT = 'E2E check-in terms: time, location and selfie are recorded.';
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p7sAAAAASUVORK5CYII=',
  'base64',
);

let t: TestApp;
let clamd: FakeClamd;
let world: ApprovalsWorld;
let staff: Awaited<ReturnType<typeof createIsolatedStaffOrg>>['staff'];
let filesRoot: string;
let photoDocumentId = '';

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-web-check-in-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-web-check-in');
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-web-check-in.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-web-check-in-docs-link-secret-0123456789',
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

describe('web check-in routes', () => {
  it('X1 consent, check in, attach a photo, today', async () => {
    const founder = await auth('founder');
    const sales = await auth('sales');

    for (const key of ['people.retention.checkin_photo', 'people.retention.checkin_location']) {
      const saved = await t
        .http()
        .put(`/v1/admin/settings/${key}`)
        .set('authorization', founder)
        .send({ value: 3, expectedVersion: null });
      expect(saved.status, show(saved)).toBe(200);
    }
    const consentSetting = await t
      .http()
      .put('/v1/admin/settings/people.attendance.consent_text')
      .set('authorization', founder)
      .send({ value: CONSENT_TEXT, expectedVersion: null });
    expect(consentSetting.status, show(consentSetting)).toBe(200);

    const employeeResponse = await t
      .http()
      .post('/v1/employees')
      .set('authorization', founder)
      .set('idempotency-key', randomUUID())
      .send({
        employeeNo: `H18-${randomUUID().slice(0, 8)}`,
        legalName: 'E2E Check-in Employee',
        employmentType: 'permanent',
        userId: world.personas.sales.userId,
      });
    expect(employeeResponse.status, show(employeeResponse)).toBe(201);
    EmployeeDtoSchema.parse(employeeResponse.body);

    const consentResponse = await t
      .http()
      .get('/v1/attendance/consent')
      .set('authorization', sales);
    expect(consentResponse.status, show(consentResponse)).toBe(200);
    const consent = AttendanceConsentStateDtoSchema.parse(consentResponse.body);
    expect(consent).toMatchObject({ enabled: true, accepted: false, text: CONSENT_TEXT });
    expect(consent.consentVersion).not.toBeNull();
    expect(consent.textSha256).not.toBeNull();

    const acceptedResponse = await t
      .http()
      .post('/v1/attendance/consent/accept')
      .set('authorization', sales)
      .send({ consentVersion: consent.consentVersion, textSha256: consent.textSha256 });
    expect(acceptedResponse.status, show(acceptedResponse)).toBe(200);
    expect(AttendanceConsentStateDtoSchema.parse(acceptedResponse.body).accepted).toBe(true);

    const createdResponse = await t
      .http()
      .post('/v1/attendance/checkins')
      .set('authorization', sales)
      .set('idempotency-key', randomUUID())
      .send({
        direction: 'in',
        clientTime: new Date().toISOString(),
        workMode: 'office',
        location: { status: 'captured', latitude: 27.7172, longitude: 85.324, accuracyM: 5 },
      });
    expect(createdResponse.status, show(createdResponse)).toBe(201);
    const checkin = AttendanceCheckinDtoSchema.parse(createdResponse.body);
    expect(checkin).toMatchObject({ direction: 'in', locationStatus: 'captured' });
    expect(checkin.serverTime).not.toBe(checkin.workDate);

    const documentResponse = await t.http().post('/v1/documents').set('authorization', sales).send({
      ownerType: 'attendance_checkin',
      ownerId: checkin.id,
      filename: 'selfie.png',
      declaredMime: 'image/png',
      sizeBytes: PNG_1X1.length,
    });
    expect(documentResponse.status, show(documentResponse)).toBe(201);
    const createdDocument = z
      .object({
        documentId: z.string().uuid(),
        versionId: z.string().uuid(),
        uploadPath: z.string(),
      })
      .parse(documentResponse.body);
    photoDocumentId = createdDocument.documentId;

    const uploadResponse = await t
      .http()
      .put(createdDocument.uploadPath)
      .set('authorization', sales)
      .set('content-type', 'image/png')
      .send(PNG_1X1);
    expect(uploadResponse.status, show(uploadResponse)).toBe(200);

    const attachedResponse = await t
      .http()
      .post(`/v1/attendance/checkins/${checkin.id}/photo`)
      .set('authorization', sales)
      .send({ documentId: createdDocument.documentId });
    expect(attachedResponse.status, show(attachedResponse)).toBe(200);
    const attachedCheckin = AttendanceCheckinDtoSchema.parse(attachedResponse.body);
    expect(attachedCheckin.photoDocumentId).toBe(createdDocument.documentId);
    expect(['pending', 'clean']).toContain(attachedCheckin.photoStatus);

    const todayResponse = await t.http().get('/v1/attendance/today').set('authorization', sales);
    expect(todayResponse.status, show(todayResponse)).toBe(200);
    expect(AttendanceTodayDtoSchema.parse(todayResponse.body)).toMatchObject({
      state: 'checked_in',
      lastCheckin: { id: checkin.id },
    });
  });

  it('X2 refusals over HTTP', async () => {
    const founder = await auth('founder');
    const sales = await auth('sales');
    const withoutConsent = await t
      .http()
      .put('/v1/admin/settings/people.attendance.consent_text')
      .set('authorization', founder)
      .send({ value: '', expectedVersion: 1 });
    expect(withoutConsent.status, show(withoutConsent)).toBe(200);

    const body = {
      direction: 'out',
      clientTime: new Date().toISOString(),
      workMode: 'office',
      location: { status: 'not_collected' },
    };
    const disabled = await t
      .http()
      .post('/v1/attendance/checkins')
      .set('authorization', sales)
      .set('idempotency-key', randomUUID())
      .send(body);
    expect(disabled.status, show(disabled)).toBe(409);
    expect(ErrorBodySchema.parse(disabled.body).error.code).toBe('checkin_disabled');

    const noKey = await t
      .http()
      .post('/v1/attendance/checkins')
      .set('authorization', sales)
      .send(body);
    expect(noKey.status, show(noKey)).toBe(400);

    const noToken = await t.http().get('/v1/attendance/consent');
    expect(noToken.status, show(noToken)).toBe(401);

    const management = await t
      .http()
      .get(`/v1/documents/${photoDocumentId}`)
      .set('authorization', await auth('management'));
    expect(management.status, show(management)).toBe(404);
  });
});
