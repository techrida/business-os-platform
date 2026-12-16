// Integration tests of FinanceRemindersSweeper (P7 unit F25): R1 to R3.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/close/finance-reminders.sweeper.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createCompanyBankAccount, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoreConfig } from '../../../platform/config/config';
import { type Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { NotifyService } from '../../../platform/notify/notify.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import { FinanceRemindersSweeper } from './finance-reminders.sweeper';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let sweeper: FinanceRemindersSweeper;
let settings: SettingsService;
let financeOf: Map<string, string>;

async function inSystem(scope: TxScope, work: (c: PoolClient) => Promise<unknown>): Promise<void> {
  const c = await ownerPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:finance-reminders-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    await work(c);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function newWorld(booksState: 'setup' | 'live' = 'live'): Promise<{
  scope: TxScope;
  financeUserId: string;
}> {
  const scope = await createTenantWithEntity(appPool);
  const financeUserId = (await createStaffUser(appPool, { ...scope, roleKeys: ['finance'] }))
    .userId;
  financeOf.set(scope.tenantId, financeUserId);
  await inSystem(scope, (c) =>
    c.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, current_generation)
       VALUES ($1, $2, $3, CASE WHEN $3 = 'live' THEN now() END,
               CASE WHEN $3 = 'live' THEN $4::uuid END, 1)`,
      [scope.tenantId, scope.organizationId, booksState, financeUserId],
    ),
  );
  return { scope, financeUserId };
}

async function notificationsOf(
  scope: TxScope,
): Promise<{ title: string; body: string; link: string; user_id: string }[]> {
  const { rows } = await ownerPool.query<{
    title: string;
    body: string;
    link: string;
    user_id: string;
  }>(
    `SELECT title, body, link, user_id FROM app.notifications
      WHERE tenant_id = $1 AND organization_id = $2 ORDER BY created_at, id`,
    [scope.tenantId, scope.organizationId],
  );
  return rows;
}

async function insertOpenException(scope: TxScope, generation = 1): Promise<void> {
  await inSystem(scope, async (c) => {
    const ev = await c.query<{ id: string }>(
      `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event, accounting_date)
       VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued', '2026-11-01') RETURNING id`,
      [scope.tenantId, scope.organizationId, randomUUID()],
    );
    await c.query(
      `INSERT INTO app.posting_exceptions
         (tenant_id, organization_id, posting_event_id, generation, code, detail, status)
       VALUES ($1, $2, $3, $4, 'NO_RULE', '{}'::jsonb, 'open')`,
      [scope.tenantId, scope.organizationId, ev.rows[0]!.id, generation],
    );
  });
}

async function insertPeriod(
  scope: TxScope,
  name: string,
  startDate: string,
  endDate: string,
): Promise<string> {
  const id = randomUUID();
  await inSystem(scope, async (c) => {
    const year = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, '2083/84', startDate, endDate],
    );
    await c.query(
      `INSERT INTO app.fiscal_periods
         (id, tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, $4, 1, 2083, 8, $5, $6, $7)`,
      [id, scope.tenantId, scope.organizationId, year.rows[0]!.id, name, startDate, endDate],
    );
  });
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  financeOf = new Map();
  const directory = {
    userIdsWithRole: vi.fn((scope: TxScope, role: string) =>
      Promise.resolve(role === 'finance' ? [financeOf.get(scope.tenantId)!].filter(Boolean) : []),
    ),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  } as unknown as UserDirectory;
  const notify = new NotifyService(db, {} as CoreConfig, directory, {} as never);
  settings = new SettingsService(db);
  sweeper = new FinanceRemindersSweeper(db, new TenantRunner(db), notify, settings);
}, 180_000);

beforeEach(() => {
  vi.clearAllMocks();
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('daily finance reminders', () => {
  it('R1: sends the exception reminder once a day', async () => {
    const now = new Date('2026-11-10T04:00:00Z');
    const w = await newWorld();
    await insertOpenException(w.scope);
    await insertOpenException(w.scope);
    await sweeper.run(now);
    let rows = await notificationsOf(w.scope);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: 'Posting exceptions are open',
      body: '2 documents are not in the books yet',
      link: '/accounting/exceptions',
      user_id: w.financeUserId,
    });
    await sweeper.run(now);
    rows = await notificationsOf(w.scope);
    expect(rows).toHaveLength(1);

    const setup = await newWorld('setup');
    await insertOpenException(setup.scope);
    await sweeper.run(now);
    expect(await notificationsOf(setup.scope)).toHaveLength(0);
  });

  it('R2: period reminder only after the target days', async () => {
    const now = new Date('2026-11-27T04:00:00Z');
    const w = await newWorld();
    await insertPeriod(w.scope, 'Kartik 2083', '2026-11-01', '2026-11-17');
    await withTx(db, w.scope, systemActor('test'), (tx) =>
      settings.set(tx, 'gl.period_close_target_days', 0),
    );
    await sweeper.run(now);
    expect(await notificationsOf(w.scope)).toHaveLength(0);

    await withTx(db, w.scope, systemActor('test'), (tx) =>
      settings.set(tx, 'gl.period_close_target_days', 5),
    );
    await sweeper.run(now);
    const rows = await notificationsOf(w.scope);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: 'Kartik 2083 is not closed',
      body: 'It ended 10 days ago',
      link: '/accounting/periods',
    });
  });

  it('R3: bank reminder for an account not reconciled to the last period end', async () => {
    const now = new Date('2026-12-10T04:00:00Z');
    const w = await newWorld();
    await insertPeriod(w.scope, 'Kartik 2083', '2026-11-01', '2026-11-30');
    const reconciled = await createCompanyBankAccount(appPool, { ...w.scope, name: 'Reconciled' });
    const other = await createCompanyBankAccount(appPool, { ...w.scope, name: 'Other' });
    await inSystem(w.scope, (c) =>
      c.query(
        `INSERT INTO app.bank_reconciliations
           (tenant_id, organization_id, bank_account_id, as_of_date, statement_balance, book_balance,
            status, prepared_by, approved_at, snapshot)
         VALUES ($1, $2, $3, '2026-11-30', 0, 0, 'approved', $4::uuid, now(), '{}'::jsonb)`,
        [w.scope.tenantId, w.scope.organizationId, reconciled.id, w.financeUserId],
      ),
    );
    await sweeper.run(now);
    const rows = await notificationsOf(w.scope);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      body: 'Other: last reconciled Never',
      link: `/accounting/bank/${other.id}`,
    });
  });
});
