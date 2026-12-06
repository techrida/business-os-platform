// The employee record over the wire (P7 unit H02, tests X1 to X5): the real AppModule registers the routes, the token
// and route grants decide who may call them, an audit-only reader gets none of an employee's values back, and an
// identity number needs a fresh sign-in (the ID token in `x-bos-id-token`, verified against the issuer's JWKS) to
// set and to reveal.
//
// Seeds its own tenant (createIsolatedStaffOrg) with the five approvals personas: founder holds every key, finance
// holds audit.read and no employee.read at all, sales holds no employee.write.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AuditEventDtoSchema,
  EmployeeDtoSchema,
  ErrorBodySchema,
  MyEmployeeDtoSchema,
  type EmployeeDto,
} from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { stepUpMaxAgeFromEnv } from '../../src/platform/auth/step-up';
import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { CLIENT_ID, startApp, type TestApp } from './support/app';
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
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-employees-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-employees');

  // AppModule reads these when it is imported. No worker is started, nothing here waits for an email or a scan.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-employees.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'e2e-p7-employees-docs-link-secret-0123456789ab',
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

// ------------------------------------------------------------------------------------------------ helpers

/** The access token of a persona. */
async function auth(key: PersonaKey): Promise<string> {
  const persona = world.personas[key];
  return `Bearer ${await t.token(staff, { userId: persona.sub, roles: persona.tokenRoles })}`;
}

/** An ID token of `key`'s own `sub`, signed in ten seconds ago. */
function idTokenFor(key: PersonaKey): Promise<string> {
  return t.issuer.mintIdToken({
    sub: world.personas[key].sub,
    authTime: Math.floor(Date.now() / 1000) - 10,
    audience: CLIENT_ID,
  });
}

/** Status plus body, so a failed assertion shows what the API actually said. */
const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

let employeeSeq = 0;

/** A new onboarding employee with no login, created by the founder. */
async function createEmployee(founder: string): Promise<EmployeeDto> {
  employeeSeq += 1;
  const res = await t
    .http()
    .post('/v1/employees')
    .set('authorization', founder)
    .set('idempotency-key', randomUUID())
    .send({
      employeeNo: `X-${String(employeeSeq).padStart(4, '0')}`,
      legalName: 'Anita Break',
      employmentType: 'permanent',
    });
  expect(res.status, show(res)).toBe(201);
  return EmployeeDtoSchema.parse(res.body);
}

// ------------------------------------------------------------------------------------------------ the tests

describe('employee routes in the real app', () => {
  it('X1 the employee routes exist in the real app', async () => {
    const founder = await auth('founder');
    const created = await createEmployee(founder);

    const read = await t.http().get(`/v1/employees/${created.id}`).set('authorization', founder);
    expect(read.status, show(read)).toBe(200);
    expect(EmployeeDtoSchema.parse(read.body).id).toBe(created.id);

    const mine = await t.http().get('/v1/me/employee').set('authorization', founder);
    expect(mine.status, show(mine)).toBe(200);
    MyEmployeeDtoSchema.parse(mine.body);
  });

  it('X2 no token is 401 and a token without the write grant is 403', async () => {
    const body = { employeeNo: 'X-0900', legalName: 'Tim Sheet', employmentType: 'permanent' };
    const anonymous = await t
      .http()
      .post('/v1/employees')
      .set('idempotency-key', randomUUID())
      .send(body);
    expect(anonymous.status, show(anonymous)).toBe(401);

    const sales = await t
      .http()
      .post('/v1/employees')
      .set('authorization', await auth('sales'))
      .set('idempotency-key', randomUUID())
      .send(body);
    expect(sales.status, show(sales)).toBe(403);
    expect(ErrorBodySchema.parse(sales.body).error.code).toBe('forbidden');
  });

  it("X3 an audit-only reader gets none of an employee's values back", async () => {
    const founder = await auth('founder');
    const created = await createEmployee(founder);
    const personal = await t
      .http()
      .patch(`/v1/employees/${created.id}/personal`)
      .set('authorization', founder)
      .send({
        expectedVersion: created.version,
        personal: {
          dateOfBirth: '1991-04-17',
          personalEmail: 'anita.private@example.test',
          personalPhone: '+977-9841-555123',
        },
      });
    expect(personal.status, show(personal)).toBe(200);
    const query = { entityType: 'employees', entityId: created.id, limit: 500 };

    // The trail holds the employee's rows (the founder sees them), so the finance read below is not vacuous.
    const full = await t.http().get('/v1/audit').query(query).set('authorization', founder);
    expect(full.status, show(full)).toBe(200);
    expect((full.body as { items: unknown[] }).items.length).toBeGreaterThan(0);

    const res = await t
      .http()
      .get('/v1/audit')
      .query(query)
      .set('authorization', await auth('finance'));
    expect(res.status, show(res)).toBe(200);
    for (const raw of (res.body as { items: unknown[] }).items) {
      const item = AuditEventDtoSchema.parse(raw);
      expect(item.before ?? null).toBeNull();
      expect(item.after ?? null).toBeNull();
      expect(item.meta ?? null).toBeNull();
    }
  });

  it('X4 an identity number needs a fresh sign-in to set and to reveal', async () => {
    const founder = await auth('founder');
    const created = await createEmployee(founder);
    const path = `/v1/employees/${created.id}/identifiers/pan`;

    const refused = await t
      .http()
      .put(path)
      .set('authorization', founder)
      .send({ value: '123456789' });
    expect(refused.status, show(refused)).toBe(401);
    expect(ErrorBodySchema.parse(refused.body).error.code).toBe('step_up_required');

    const idToken = await idTokenFor('founder');
    const set = await t
      .http()
      .put(path)
      .set('authorization', founder)
      .set('x-bos-id-token', idToken)
      .send({ value: '123456789' });
    expect(set.status, show(set)).toBe(200);
    expect(set.body).toMatchObject({ kind: 'pan', last4: '6789' });

    const reveal = await t
      .http()
      .post(`${path}/reveal`)
      .set('authorization', founder)
      .set('x-bos-id-token', idToken);
    expect(reveal.status, show(reveal)).toBe(200);
    expect(reveal.body).toEqual({ value: '123456789' });
  });

  it('X5 a reveal without a fresh sign-in is refused and audits nothing', async () => {
    const founder = await auth('founder');
    const created = await createEmployee(founder);
    const freshToken = await idTokenFor('founder');
    const identifierPath = `/v1/employees/${created.id}/identifiers/pan`;
    const set = await t
      .http()
      .put(identifierPath)
      .set('authorization', founder)
      .set('x-bos-id-token', freshToken)
      .send({ value: '123456789' });
    expect(set.status, show(set)).toBe(200);
    const account = await t
      .http()
      .post(`/v1/employees/${created.id}/bank-accounts`)
      .set('authorization', founder)
      .set('idempotency-key', randomUUID())
      .set('x-bos-id-token', freshToken)
      .send({
        bankName: 'Nabil Bank',
        accountName: 'Anita Break',
        accountNumber: '0012 3456 7890',
        isPrimary: true,
      });
    expect(account.status, show(account)).toBe(201);
    const accountId = (account.body as { id: string }).id;

    // Signed in a minute before the configured step-up window opens.
    const staleToken = await t.issuer.mintIdToken({
      sub: world.personas.founder.sub,
      authTime:
        Math.floor(Date.now() / 1000) -
        stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS) -
        60,
      audience: CLIENT_ID,
    });
    const reveals = [
      { path: `${identifierPath}/reveal`, action: 'employee.identifier.revealed' },
      {
        path: `/v1/employees/${created.id}/bank-accounts/${accountId}/reveal`,
        action: 'employee.bank.revealed',
      },
    ];
    const revealEvents = async (action: string): Promise<number> => {
      const res = await t
        .http()
        .get('/v1/audit')
        .query({ action, limit: 500 })
        .set('authorization', founder);
      expect(res.status, show(res)).toBe(200);
      return (res.body as { items: unknown[] }).items.length;
    };

    for (const { path, action } of reveals) {
      const before = await revealEvents(action);
      for (const idToken of [undefined, staleToken]) {
        const req = t.http().post(path).set('authorization', founder);
        const res = idToken === undefined ? await req : await req.set('x-bos-id-token', idToken);
        expect(res.status, `${path} ${show(res)}`).toBe(401);
        expect(ErrorBodySchema.parse(res.body).error.code).toBe('step_up_required');
      }
      expect(await revealEvents(action), path).toBe(before);

      // The count moves on a real reveal, so the equality above is not vacuous.
      const ok = await t
        .http()
        .post(path)
        .set('authorization', founder)
        .set('x-bos-id-token', freshToken);
      expect(ok.status, show(ok)).toBe(200);
      expect(await revealEvents(action), path).toBe(before + 1);
    }
  });
});
