// Integration test of expense categories and limits (P7 unit H14, tests W1 to W3) on a real Postgres with RLS: the
// service runs as bos_app inside withTx, so a read outside a tenant scope would find nothing.
// Run: pnpm --filter @bos/api exec vitest run src/modules/expenses/expense-config.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ExpenseCategoryDtoSchema, ExpenseLimitDtoSchema } from '@bos/contracts';
import { createExpenseAccount, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { ExpenseConfigService } from './expense-config.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA1: TxScope;
let scopeA2: TxScope;
let userId = '';
let actor: Actor;
let service: ExpenseConfigService;
let accountA1 = { id: '', name: '' };
let accountA2 = { id: '', name: '' };

/** The status and JSON body of a refused call. */
async function refusal(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException)
      return { status: error.getStatus(), body: error.getResponse() };
    throw error;
  }
  throw new Error('expected a refusal');
}

const name = (base: string) => `${base} ${randomUUID().slice(0, 6)}`;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scopeA1 = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const otherEntityId = randomUUID();
  await withTx(db, scopeA1, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${otherEntityId}, ${scopeA1.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                  ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
    ),
  );
  scopeA2 = { tenantId: scopeA1.tenantId, organizationId: otherEntityId };
  userId = (await createStaffUser(appPool, { ...scopeA1, idpOrgId: tenant.idpOrgId })).userId;
  actor = { kind: 'user', id: userId, correlationId: 'test-corr' };
  accountA1 = await createExpenseAccount(appPool, { ...scopeA1, name: 'Travel and meals' });
  accountA2 = await createExpenseAccount(appPool, { ...scopeA2, name: 'A2 travel' });
  service = new ExpenseConfigService(db);
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('expense categories and limits', () => {
  it('W1 a category names its account; limits list newest first', async () => {
    const travel = await service.createCategory(scopeA1, actor, userId, {
      name: name('Travel'),
      expenseAccountId: accountA1.id,
      receiptRequired: true,
    });
    expect(travel.expenseAccountName).toBe(accountA1.name);
    expect(() => ExpenseCategoryDtoSchema.parse(travel)).not.toThrow();
    const listed = await service.listCategories(scopeA1, actor);
    expect(listed.find((c) => c.id === travel.id)).toEqual(travel);

    await service.createLimit(scopeA1, actor, userId, {
      categoryId: travel.id,
      basis: 'per_claim',
      limitNpr: '1000.00',
      onBreach: 'escalate',
      effectiveFrom: '2026-01-01',
    });
    await service.createLimit(scopeA1, actor, userId, {
      categoryId: travel.id,
      basis: 'per_day',
      limitNpr: '500.00',
      onBreach: 'block',
      effectiveFrom: '2026-06-01',
    });
    const limits = (await service.listLimits(scopeA1, actor)).filter(
      (l) => l.categoryId === travel.id,
    );
    expect(limits.map((l) => l.effectiveFrom)).toEqual(['2026-06-01', '2026-01-01']);
    for (const l of limits) expect(() => ExpenseLimitDtoSchema.parse(l)).not.toThrow();
  });

  it('W2 an active name is taken once per entity', async () => {
    const travel = name('Travel');
    const first = await service.createCategory(scopeA1, actor, userId, {
      name: travel,
      expenseAccountId: accountA1.id,
      receiptRequired: true,
    });
    const taken = await refusal(
      service.createCategory(scopeA1, actor, userId, {
        name: ` ${travel.toLowerCase()} `,
        expenseAccountId: accountA1.id,
        receiptRequired: true,
      }),
    );
    expect(taken).toEqual({
      status: 409,
      body: {
        code: 'expense_category_name_taken',
        message: 'An active category already has this name.',
      },
    });

    await service.updateCategory(scopeA1, actor, first.id, {
      expectedVersion: first.version,
      category: { status: 'retired' },
    });
    const again = await service.createCategory(scopeA1, actor, userId, {
      name: travel,
      expenseAccountId: accountA1.id,
      receiptRequired: true,
    });
    expect(again.status).toBe('active');

    const inA2 = await service.createCategory(scopeA2, actor, userId, {
      name: travel,
      expenseAccountId: accountA2.id,
      receiptRequired: true,
    });
    expect(inA2.expenseAccountName).toBe(accountA2.name);
  });

  it('W3 bad references and dates are refused', async () => {
    const foreignAccount = await refusal(
      service.createCategory(scopeA1, actor, userId, {
        name: name('Taxi'),
        expenseAccountId: accountA2.id,
        receiptRequired: true,
      }),
    );
    expect(foreignAccount).toEqual({
      status: 400,
      body: { code: 'bad_request', message: 'Choose an expense account of this company.' },
    });

    const unknownRole = await refusal(
      service.createLimit(scopeA1, actor, userId, {
        roleKey: 'nobody',
        basis: 'per_claim',
        limitNpr: '100.00',
        onBreach: 'block',
        effectiveFrom: '2026-01-01',
      }),
    );
    expect(unknownRole).toEqual({
      status: 400,
      body: { code: 'bad_request', message: 'Unknown role.' },
    });

    const backwards = await refusal(
      service.createLimit(scopeA1, actor, userId, {
        basis: 'per_claim',
        limitNpr: '100.00',
        onBreach: 'block',
        effectiveFrom: '2026-06-01',
        effectiveTo: '2026-05-31',
      }),
    );
    expect(backwards).toEqual({
      status: 400,
      body: { code: 'bad_request', message: 'The end date is before the start date.' },
    });

    const retired = await service.createCategory(scopeA1, actor, userId, {
      name: name('Gifts'),
      expenseAccountId: accountA1.id,
      receiptRequired: false,
    });
    const retiredNow = await service.updateCategory(scopeA1, actor, retired.id, {
      expectedVersion: retired.version,
      category: { status: 'retired' },
    });
    const onRetired = await refusal(
      service.createLimit(scopeA1, actor, userId, {
        categoryId: retired.id,
        basis: 'per_claim',
        limitNpr: '100.00',
        onBreach: 'block',
        effectiveFrom: '2026-01-01',
      }),
    );
    expect(onRetired).toEqual({
      status: 400,
      body: { code: 'bad_request', message: 'Choose an active category.' },
    });

    const stale = await refusal(
      service.updateCategory(scopeA1, actor, retired.id, {
        expectedVersion: retired.version,
        category: { receiptRequired: true },
      }),
    );
    expect(retiredNow.version).toBe(retired.version + 1);
    expect(stale.status).toBe(409);
    expect(JSON.stringify(stale.body)).toContain(
      'This record was changed by someone else; reload it and try again',
    );
  });
});
