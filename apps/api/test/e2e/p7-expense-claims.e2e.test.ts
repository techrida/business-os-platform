// H14 expense routes against the real app.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ExpenseClaimDtoSchema,
  ExpenseCategoryDtoSchema,
  ExpenseClaimPreviewDtoSchema,
  MeResponseSchema,
  MyEmployeeDtoSchema,
} from '@bos/contracts';
import { createExpenseAccount, createCostCenter } from '@bos/db';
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

let scope: { tenantId: string; organizationId: string };
let costCenterId: string;
let accountId: string;
beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p7-expenses-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  scope = { tenantId: isolated.tenantId, organizationId: isolated.staff.organizationId };
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p7-expenses');

  // AppModule reads these when it is imported. No worker is started.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p7-expenses.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'an-integration-test-secret-of-32-plus-chars',
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
  });
  costCenterId = (await createCostCenter(world.pool, scope)).costCenterId;
  accountId = (await createExpenseAccount(world.pool, scope)).id;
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

async function ensureEmployee(founder: string, persona: string) {
  const mine = await t.http().get('/v1/me/employee').set('authorization', persona);
  expect(mine.status, show(mine)).toBe(200);
  if (MyEmployeeDtoSchema.parse(mine.body).employee !== null) return;
  const me = await t.http().get('/v1/me').set('authorization', persona);
  expect(me.status, show(me)).toBe(200);
  const userId = MeResponseSchema.parse(me.body).id;
  if (!userId) throw new Error('Expected a staff user id');
  const created = await t
    .http()
    .post('/v1/employees')
    .set('authorization', founder)
    .set('idempotency-key', randomUUID())
    .send({
      employeeNo: 'E2E-' + randomUUID().slice(0, 8),
      legalName: 'Claire Receipts',
      employmentType: 'permanent',
      joinDate: '2020-01-01',
      userId,
    });
  expect(created.status, show(created)).toBe(201);
}
async function draft(authz: string) {
  const reply = await t
    .http()
    .post('/v1/expenses/claims')
    .set('authorization', authz)
    .send({ purpose: 'Client visit', costCenterId });
  expect(reply.status, show(reply)).toBe(201);
  return ExpenseClaimDtoSchema.parse(reply.body);
}
async function category(authz: string) {
  const reply = await t
    .http()
    .post('/v1/expenses/categories')
    .set('authorization', authz)
    .send({ name: 'Travel ' + randomUUID(), expenseAccountId: accountId, receiptRequired: false });
  expect(reply.status, show(reply)).toBe(201);
  return ExpenseCategoryDtoSchema.parse(reply.body);
}
async function submit(authz: string, claimId: string, expectedVersion: number, categoryId: string) {
  const saved = await t
    .http()
    .put(`/v1/expenses/claims/${claimId}/lines`)
    .set('authorization', authz)
    .send({
      expectedVersion,
      lines: [
        {
          expenseDate: '2026-12-07',
          amount: '100',
          taxAmount: '0',
          categoryId,
          currency: 'NPR',
          paymentMethod: 'cash',
          receiptDocumentIds: [],
        },
      ],
    });
  expect(saved.status, show(saved)).toBe(200);
  const claim = ExpenseClaimDtoSchema.parse(saved.body);
  const preview = await t
    .http()
    .post(`/v1/expenses/claims/${claimId}/preview`)
    .set('authorization', authz);
  expect(preview.status, show(preview)).toBe(200);
  expect(ExpenseClaimPreviewDtoSchema.parse(preview.body).blockers).toEqual([]);
  const result = await t
    .http()
    .post(`/v1/expenses/claims/${claimId}/submit`)
    .set('authorization', authz)
    .set('idempotency-key', randomUUID())
    .send({ expectedVersion: claim.version });
  expect(result.status, show(result)).toBe(200);
  expect(ExpenseClaimDtoSchema.parse(result.body).status).toBe('submitted');
}
describe('expense claim routes', () => {
  it('X1 the routes exist: category, claim, lines, preview, submit', async () => {
    const founder = await auth('founder');
    await ensureEmployee(founder, founder);
    const c = await category(founder);
    const claim = await draft(founder);
    await submit(founder, claim.id, claim.version, c.id);
  });
  it('X2 submit needs the key; settings need the config grant', async () => {
    const founder = await auth('founder');
    const sales = await auth('sales');
    await ensureEmployee(founder, sales);
    const claim = await draft(sales);
    const noKey = await t
      .http()
      .post(`/v1/expenses/claims/${claim.id}/submit`)
      .set('authorization', sales)
      .send({ expectedVersion: claim.version });
    expect(noKey.status, show(noKey)).toBe(400);
    const setup = await t
      .http()
      .post('/v1/expenses/categories')
      .set('authorization', sales)
      .send({ name: 'Not allowed', expenseAccountId: accountId, receiptRequired: false });
    expect(setup.status, show(setup)).toBe(403);
    const limits = await t.http().get('/v1/expenses/limits').set('authorization', sales);
    expect(limits.status, show(limits)).toBe(403);
    const categories = await t.http().get('/v1/expenses/categories').set('authorization', sales);
    expect(categories.status, show(categories)).toBe(200);
  });
  it('X3 receipt upload goes through the documents kernel with the claim owner type', async () => {
    const founder = await auth('founder');
    await ensureEmployee(founder, founder);
    const claim = await draft(founder);
    const upload = (declaredMime: string) =>
      t
        .http()
        .post('/v1/documents')
        .set('authorization', founder)
        .send({
          ownerType: 'expense_claim',
          ownerId: claim.id,
          filename: declaredMime === 'image/png' ? 'receipt.png' : 'receipt.pdf',
          declaredMime,
          sizeBytes: 68,
        });
    const image = await upload('image/png');
    expect(image.status, show(image)).toBe(201);
    const pdf = await upload('application/pdf');
    expect(pdf.status, show(pdf)).toBeGreaterThanOrEqual(400);
    expect(pdf.status, show(pdf)).toBeLessThan(500);
    const c = await category(founder);
    await submit(founder, claim.id, claim.version, c.id);
    const refused = await upload('image/png');
    expect([403, 409], show(refused)).toContain(refused.status);
  });
});
