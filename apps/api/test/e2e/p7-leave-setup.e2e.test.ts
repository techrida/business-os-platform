// The leave setup routes over the wire (P7 unit H11): the real AppModule, guards and services on Postgres. The Founder
// creates a type, adds a rule, activates it, opens a leave year and runs accrual; Sales reads but cannot set up.
// Seeds its own tenant, as step-up.e2e.test.ts does, so the leave year touches no other suite.
// Run with: pnpm --filter @bos/api test:e2e test/e2e/p7-leave-setup.e2e.test.ts
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ErrorBodySchema,
  LeaveAccrualRunDtoSchema,
  LeaveBalanceDtoSchema,
  LeaveTypeDtoSchema,
  LeaveYearDtoSchema,
} from '@bos/contracts';
import { bsMonthOfDay, bsMonthRange, kathmanduDateString } from '@bos/locale';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { bounds } from '../../src/modules/leave/leave-years.service';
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
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-leave-setup-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-leave-setup');
  // AppModule reads these when it is imported; nothing here sends mail or scans a file.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-leave-setup.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: randomUUID() + randomUUID(),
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

/** The whole BS month before the one holding today (Kathmandu). */
function previousBsMonth(): { start: string; end: string } {
  const { bsYear, bsMonth } = bsMonthOfDay(kathmanduDateString(new Date()));
  return bsMonth === 1 ? bsMonthRange(bsYear - 1, 12) : bsMonthRange(bsYear, bsMonth - 1);
}

describe('leave setup routes', () => {
  it('X1 the routes exist: create a type, add a rule, activate, open a year, run accrual', async () => {
    const founder = await auth('founder');
    const letters = randomUUID()
      .replace(/[^a-f]/g, '')
      .slice(0, 6)
      .padEnd(6, 'a');
    const created = await t
      .http()
      .post('/v1/leave/types')
      .set('authorization', founder)
      .send({ key: `e2e_${letters}`, name: `E2E leave ${letters}`, paid: true, sensitive: false });
    expect(created.status, show(created)).toBe(201);
    const type = LeaveTypeDtoSchema.parse(created.body);

    const ruled = await t
      .http()
      .post(`/v1/leave/types/${type.id}/policies`)
      .set('authorization', founder)
      .send({
        expectedVersion: type.version,
        policy: {
          effectiveFrom: '2000-01-01',
          accrualMethod: 'monthly',
          accrualDays: '1.00',
          eligibility: {},
          allowHalfDay: true,
          allowNegative: false,
          countNonWorkingDays: false,
          payrollImpact: 'none',
        },
      });
    expect(ruled.status, show(ruled)).toBe(201);
    const withRule = LeaveTypeDtoSchema.parse(ruled.body);
    expect(withRule.policyInForce).toMatchObject({ confirmed: false, accrualDays: '1.00' });

    const activated = await t
      .http()
      .post(`/v1/leave/types/${type.id}/activate`)
      .set('authorization', founder)
      .send({ expectedVersion: withRule.version });
    expect(activated.status, show(activated)).toBe(200);
    expect(LeaveTypeDtoSchema.parse(activated.body).status).toBe('active');

    // Accrual needs an open leave year holding the period; nothing opens one by itself.
    const month = previousBsMonth();
    const b = bounds('fiscal_year', month.end);
    const opened = await t
      .http()
      .post('/v1/leave/years')
      .set('authorization', founder)
      .send({ label: b.label, startDate: b.start, endDate: b.end });
    expect(opened.status, show(opened)).toBe(201);

    const years = await t.http().get('/v1/leave/years').set('authorization', founder);
    expect(years.status, show(years)).toBe(200);
    expect(
      LeaveYearDtoSchema.array()
        .parse(years.body)
        .map((y) => y.label),
    ).toContain(b.label);

    const run = await t
      .http()
      .post('/v1/leave/accrual-runs')
      .set('authorization', founder)
      .send({ periodStart: month.start, periodEnd: month.end });
    expect(run.status, show(run)).toBe(201);
    expect(LeaveAccrualRunDtoSchema.parse(run.body).status).toBe('completed');

    const balances = await t.http().get('/v1/leave/balances').set('authorization', founder);
    expect(balances.status, show(balances)).toBe(200);
    expect(balances.headers['x-total-count']).toMatch(/^\d+$/);
    expect(() => LeaveBalanceDtoSchema.array().parse(balances.body)).not.toThrow();
  });

  it('X2 setup needs leave.config.manage; adjustments need the key', async () => {
    const sales = await auth('sales');
    const create = await t
      .http()
      .post('/v1/leave/types')
      .set('authorization', sales)
      .send({ key: 'e2e_sales', name: 'E2E sales leave', paid: true, sensitive: false });
    expect(create.status, show(create)).toBe(403);
    expect(ErrorBodySchema.parse(create.body).error.code).toBe('forbidden');

    const read = await t.http().get('/v1/leave/types').set('authorization', sales);
    expect(read.status, show(read)).toBe(200);
    expect(() => LeaveTypeDtoSchema.array().parse(read.body)).not.toThrow();

    const runs = await t.http().get('/v1/leave/accrual-runs').set('authorization', sales);
    expect(runs.status, show(runs)).toBe(403);

    const founder = await auth('founder');
    const adjust = await t.http().post('/v1/leave/adjustments').set('authorization', founder).send({
      employeeId: randomUUID(),
      leaveTypeId: randomUUID(),
      leaveYearId: randomUUID(),
      entryKind: 'opening',
      days: '1.00',
      effectiveDate: '2026-12-01',
      note: 'E2E opening balance',
    });
    expect(adjust.status, show(adjust)).toBe(400);
  });
});
