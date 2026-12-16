// H23 payroll-input register end to end (X1): build, waive, lock, reopen request, finance and management approval,
// then version 2 draft. Real app over HTTP, real Postgres with seedKernelRows grants and workflows.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ApprovalRequestDtoSchema,
  PayrollRegisterDetailDtoSchema,
  PayrollRegisterDtoSchema,
} from '@bos/contracts';
import {
  attendanceDays,
  attendancePeriods,
  createStaffUser,
  employees,
  rolePermissions,
} from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { systemActor, withTx } from '../../src/platform/db/tx';
import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
} from './support/fixtures';

vi.setConfig({ hookTimeout: 300_000, testTimeout: 60_000 });

const e2e = inject('e2e');
let t: TestApp;
let clamd: FakeClamd;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };
let filesRoot: string;
let hrStaff: { sub: string };
let hrHead: { sub: string };
let periodId: string;

function datesInclusive(from: string, to: string): string[] {
  const out: string[] = [];
  for (
    let time = Date.parse(`${from}T00:00:00Z`);
    time <= Date.parse(`${to}T00:00:00Z`);
    time += 86_400_000
  ) {
    out.push(new Date(time).toISOString().slice(0, 10));
  }
  return out;
}

function subOf(userId: string): Promise<string> {
  return world.pool
    .query<{ zitadel_user_id: string }>('SELECT zitadel_user_id FROM app.users WHERE id = $1', [
      userId,
    ])
    .then((result) => {
      const sub = result.rows[0]?.zitadel_user_id;
      if (sub === undefined) throw new Error(`user ${userId} not found`);
      return sub;
    });
}

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-payroll-inputs-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-payroll-inputs');
  const scope = { tenantId: isolated.tenantId, organizationId: isolated.staff.organizationId };
  const ownerDb = drizzle({ client: world.pool });
  const hrStaffId = (
    await createStaffUser(world.pool, {
      ...scope,
      idpOrgId: isolated.staff.idpOrgId,
      roleKeys: ['hr'],
    })
  ).userId;
  const hrHeadId = (
    await createStaffUser(world.pool, {
      ...scope,
      idpOrgId: isolated.staff.idpOrgId,
      roleKeys: ['hr'],
    })
  ).userId;
  hrStaff = { sub: await subOf(hrStaffId) };
  hrHead = { sub: await subOf(hrHeadId) };
  const employeeId = randomUUID();
  periodId = randomUUID();
  await withTx(ownerDb, scope, systemActor('e2e-payroll-inputs'), async (tx) => {
    await tx
      .insert(rolePermissions)
      .values(
        [
          ['hr', 'payroll_input.read'],
          ['hr', 'payroll_input.prepare'],
          ['hr', 'payroll_input.lock'],
          ['finance', 'payroll_input.read'],
          ['finance', 'payroll_input.manual.approve'],
        ].map(([roleKey, permission]) => ({
          tenantId: scope.tenantId,
          roleKey: roleKey!,
          permission: permission!,
          scope: 'all' as const,
          seeded: false,
        })),
      )
      .onConflictDoNothing();
    await tx.insert(employees).values({
      id: employeeId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      employeeNo: 'E2E-001',
      legalName: 'E2E Employee',
      status: 'active',
      joinDate: null,
    });
    await tx.insert(attendancePeriods).values({
      id: periodId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      periodStart: '2026-11-17',
      periodEnd: '2026-12-15',
      bsYear: 2083,
      bsMonth: 8,
      status: 'open',
    });
    await tx.insert(attendanceDays).values(
      datesInclusive('2026-11-17', '2026-12-15').map((workDate) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId,
        workDate,
        dayKind: 'workday' as const,
        status: 'present' as const,
        workedMinutes: 480,
        periodId,
      })),
    );
    await tx
      .update(attendancePeriods)
      .set({
        status: 'locked',
        lockedAt: new Date('2026-12-16T06:00:00Z'),
        lockedBy: hrStaffId,
        lockCount: 1,
      })
      .where(eq(attendancePeriods.id, periodId));
  });
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-payroll-inputs.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'an-integration-test-secret-of-32-plus-chars',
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

async function tokenFor(sub: string, roles: readonly string[]): Promise<string> {
  return `Bearer ${await t.token(staff, { userId: sub, roles })}`;
}

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

describe('payroll-input register end to end', () => {
  it('X1 reopen through the period approval makes version 2', async () => {
    const hrStaffToken = await tokenFor(hrStaff.sub, ['hr']);
    const hrHeadToken = await tokenFor(hrHead.sub, ['hr']);
    const financeToken = await tokenFor(world.personas.finance.sub, ['finance']);
    const managementToken = await tokenFor(world.personas.management.sub, ['management']);

    const built = await t
      .http()
      .post('/v1/payroll-inputs/registers')
      .set('authorization', hrStaffToken)
      .send({ periodId });
    expect(built.status, show(built)).toBe(201);
    let detail = PayrollRegisterDetailDtoSchema.parse(built.body);
    expect(detail.status).toBe('draft');
    expect(detail.versionNo).toBe(1);

    for (;;) {
      const blocker = detail.exceptions.find(
        (e) => e.severity === 'blocker' && e.waivedBy === null,
      );
      if (blocker === undefined) break;
      const waived = await t
        .http()
        .post(`/v1/payroll-inputs/exceptions/${blocker.id}/waive`)
        .set('authorization', hrStaffToken)
        .send({ expectedVersion: blocker.version, reason: 'E2E waiver' });
      expect(waived.status, show(waived)).toBe(200);
      detail = PayrollRegisterDetailDtoSchema.parse(waived.body);
    }
    expect(detail.openBlockers).toBe(0);

    const lockedRes = await t
      .http()
      .post(`/v1/payroll-inputs/registers/${detail.id}/lock`)
      .set('authorization', hrHeadToken)
      .send({ expectedVersion: detail.version });
    expect(lockedRes.status, show(lockedRes)).toBe(200);
    const locked = PayrollRegisterDetailDtoSchema.parse(lockedRes.body);
    expect(locked.status).toBe('locked');

    const reopen = await t
      .http()
      .post(`/v1/payroll-inputs/registers/${locked.id}/reopen-request`)
      .set('authorization', hrHeadToken)
      .set('idempotency-key', randomUUID())
      .send({
        expectedVersion: locked.version,
        scope: 'register_only',
        reason: 'Wrong overtime',
      });
    expect(reopen.status, show(reopen)).toBe(200);
    PayrollRegisterDetailDtoSchema.parse(reopen.body);

    const requestRows = await world.pool.query<{ id: string; version: number }>(
      `SELECT id, version FROM app.approval_requests
        WHERE document_type = 'payroll_period_reopen' AND document_id = $1`,
      [periodId],
    );
    const requestId = requestRows.rows[0]?.id;
    if (requestId === undefined) throw new Error('the period reopen request row was not created');
    let requestVersion = requestRows.rows[0]!.version;

    const financeDecision = await t
      .http()
      .post(`/v1/approvals/requests/${requestId}/actions`)
      .set('authorization', financeToken)
      .set('idempotency-key', randomUUID())
      .send({ action: 'approve', expectedVersion: requestVersion });
    expect(financeDecision.status, show(financeDecision)).toBe(200);
    const afterFinance = ApprovalRequestDtoSchema.parse(financeDecision.body);
    expect(afterFinance.status).toBe('pending');
    requestVersion = afterFinance.version;

    const managementDecision = await t
      .http()
      .post(`/v1/approvals/requests/${requestId}/actions`)
      .set('authorization', managementToken)
      .set('idempotency-key', randomUUID())
      .send({ action: 'approve', expectedVersion: requestVersion });
    expect(managementDecision.status, show(managementDecision)).toBe(200);
    expect(ApprovalRequestDtoSchema.parse(managementDecision.body).status).toBe('approved');

    const listed = await t
      .http()
      .get(`/v1/payroll-inputs/registers?periodId=${periodId}`)
      .set('authorization', hrStaffToken);
    expect(listed.status, show(listed)).toBe(200);
    expect(listed.headers['x-total-count']).toBe('2');
    const registers = z.array(PayrollRegisterDtoSchema).parse(listed.body);
    expect(registers).toHaveLength(2);
    const v1 = registers.find((r) => r.versionNo === 1);
    const v2 = registers.find((r) => r.versionNo === 2);
    expect(v1).toMatchObject({ status: 'superseded', reopenReason: 'Wrong overtime' });
    expect(v2).toMatchObject({ status: 'draft' });
  });
});
