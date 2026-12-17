// Integration test of the "Finish setting up" status on a real Postgres (P7 unit X-U06): each step's done rule
// against the tables it reads, and the status route's per-entity scoping and all-done flag.
// Run: pnpm --filter @bos/api exec vitest run src/platform/setup/setup.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { EMPTY_COMPANY_PROFILE, GL_ACCOUNT_ROLES } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../db/tx';
import { SetupService } from './setup.service';
import { SETUP_STEPS } from './steps';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  service = new SetupService(db);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

async function freshEntity(): Promise<{ scope: TxScope; userId: string }> {
  const t = await createTenantWithEntity(appPool);
  const { userId } = await createStaffUser(appPool, {
    tenantId: t.tenantId,
    organizationId: t.organizationId,
    idpOrgId: t.idpOrgId,
  });
  return {
    scope: { tenantId: t.tenantId, organizationId: t.organizationId },
    userId,
  };
}

async function seed(scope: TxScope, statement: SQL): Promise<void> {
  await withTx(db, scope, systemActor('test'), (tx) => tx.execute(statement));
}

async function seedId(scope: TxScope, statement: SQL): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(statement);
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error('expected an inserted row id');
    return id;
  });
}

async function seedSetting(
  scope: TxScope,
  key: string,
  version: number,
  value: unknown,
): Promise<void> {
  await seed(
    scope,
    sql`INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${key}, ${version}, ${JSON.stringify(value)}::jsonb)`,
  );
}

async function stepDone(scope: TxScope, key: string): Promise<boolean> {
  const step = SETUP_STEPS.find((s) => s.key === key)!;
  return withTx(db, scope, systemActor('test'), (tx) => step.isDone(tx, scope), READ_ONLY);
}

let service: SetupService;
const today = kathmanduDateString(new Date());
const thisBsYear = bsMonthOfDay(today).bsYear;

describe('platform steps', () => {
  it('company profile needs a name, a logo and an address', async () => {
    const entity = await freshEntity();
    expect(await stepDone(entity.scope, 'company-profile')).toBe(false);

    await seedSetting(entity.scope, 'entity.profile', 1, {
      ...EMPTY_COMPANY_PROFILE,
      displayName: 'Acme',
    });
    expect(await stepDone(entity.scope, 'company-profile')).toBe(false);

    await seedSetting(entity.scope, 'entity.profile', 2, {
      ...EMPTY_COMPANY_PROFILE,
      displayName: 'Acme',
      logoDocumentId: randomUUID(),
    });
    expect(await stepDone(entity.scope, 'company-profile')).toBe(false);

    await seedSetting(entity.scope, 'entity.address', 1, { line1: 'Putalisadak' });
    expect(await stepDone(entity.scope, 'company-profile')).toBe(true);
  });

  it('currencies need a rate for every enabled foreign currency', async () => {
    const entity = await freshEntity();
    expect(await stepDone(entity.scope, 'currencies')).toBe(false);

    await seed(
      entity.scope,
      sql`INSERT INTO app.fx_rates (tenant_id, currency, rate_npr, rate_date)
          VALUES (${entity.scope.tenantId}, 'INR', '1.600000', '2026-07-17')`,
    );
    expect(await stepDone(entity.scope, 'currencies')).toBe(false);

    await seed(
      entity.scope,
      sql`INSERT INTO app.fx_rates (tenant_id, currency, rate_npr, rate_date)
          VALUES (${entity.scope.tenantId}, 'USD', '135.000000', '2026-07-17')`,
    );
    expect(await stepDone(entity.scope, 'currencies')).toBe(true);

    const nprOnly = await freshEntity();
    await seedSetting(nprOnly.scope, 'currency.enabled', 1, ['NPR']);
    expect(await stepDone(nprOnly.scope, 'currencies')).toBe(true);
  });

  it('tax codes need one code in force today', async () => {
    const entity = await freshEntity();
    expect(await stepDone(entity.scope, 'tax-codes')).toBe(false);

    await seed(
      entity.scope,
      sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from, effective_to)
          VALUES (${entity.scope.tenantId}, 'VAT13OLD', 'VAT 13% (old)', 'vat', 1300, true, '2020-01-01', '2021-01-01')`,
    );
    expect(await stepDone(entity.scope, 'tax-codes')).toBe(false);

    await seed(
      entity.scope,
      sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from, effective_to)
          VALUES (${entity.scope.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01', NULL)`,
    );
    expect(await stepDone(entity.scope, 'tax-codes')).toBe(true);
  });

  it('numbering needs a counter or a saved memo prefix', async () => {
    const entity = await freshEntity();
    expect(await stepDone(entity.scope, 'numbering')).toBe(false);

    await seedSetting(entity.scope, 'numbering.memo_prefix', 1, 'MEMO');
    expect(await stepDone(entity.scope, 'numbering')).toBe(true);

    const withSeries = await freshEntity();
    await seed(
      withSeries.scope,
      sql`INSERT INTO app.number_series (tenant_id, organization_id, key, fiscal_year, prefix)
          VALUES (${withSeries.scope.tenantId}, ${withSeries.scope.organizationId}, 'memo', '2082/83', 'MEMO')`,
    );
    expect(await stepDone(withSeries.scope, 'numbering')).toBe(true);
  });

  it('departments need one active department', async () => {
    const entity = await freshEntity();
    expect(await stepDone(entity.scope, 'departments')).toBe(false);

    await seed(
      entity.scope,
      sql`INSERT INTO app.departments (tenant_id, organization_id, name, status, retired_at)
          VALUES (${entity.scope.tenantId}, ${entity.scope.organizationId}, 'Old department', 'retired', now())`,
    );
    expect(await stepDone(entity.scope, 'departments')).toBe(false);

    await seed(
      entity.scope,
      sql`INSERT INTO app.departments (tenant_id, organization_id, name, status, retired_at)
          VALUES (${entity.scope.tenantId}, ${entity.scope.organizationId}, 'Operations', 'active', NULL)`,
    );
    expect(await stepDone(entity.scope, 'departments')).toBe(true);
  });

  it('workflows need one definition with a published version', async () => {
    const entity = await freshEntity();
    const scope = entity.scope;
    expect(await stepDone(scope, 'workflows')).toBe(false);

    const defId = await seedId(
      scope,
      sql`INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'test_memo', 'Test memo approval', 'test_memo')
          RETURNING id`,
    );
    expect(await stepDone(scope, 'workflows')).toBe(false);

    const verId = await seedId(
      scope,
      sql`INSERT INTO app.workflow_versions
            (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${defId}, 1, 'published', '{}'::jsonb, now(), NULL)
          RETURNING id`,
    );
    await seed(
      scope,
      sql`UPDATE app.workflow_definitions SET current_version_id = ${verId} WHERE id = ${defId}`,
    );
    expect(await stepDone(scope, 'workflows')).toBe(true);
  });
});

describe('module steps', () => {
  it('chart of accounts needs an active account and every required role', async () => {
    const entity = await freshEntity();
    const scope = entity.scope;
    expect(await stepDone(scope, 'chart-of-accounts')).toBe(false);

    const accountId = await seedId(
      scope,
      sql`INSERT INTO app.gl_accounts
            (tenant_id, organization_id, code, name, type, normal_side, effective_from, status, retired_at)
          VALUES (${scope.tenantId}, ${scope.organizationId}, '1000', 'Cash', 'asset', 'debit',
                  '2026-07-17', 'active', NULL)
          RETURNING id`,
    );
    expect(await stepDone(scope, 'chart-of-accounts')).toBe(false);

    const required = GL_ACCOUNT_ROLES.filter((r) => r.required).map((r) => r.key);
    const last = required[required.length - 1]!;
    for (const key of required.slice(0, -1)) {
      await seed(
        scope,
        sql`INSERT INTO app.gl_account_roles
              (tenant_id, organization_id, role_key, gl_account_id, effective_from)
            VALUES (${scope.tenantId}, ${scope.organizationId}, ${key}, ${accountId}, '2026-07-17')`,
      );
    }
    expect(await stepDone(scope, 'chart-of-accounts')).toBe(false);

    await seed(
      scope,
      sql`INSERT INTO app.gl_account_roles
            (tenant_id, organization_id, role_key, gl_account_id, effective_from)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${last}, ${accountId}, '2026-07-17')`,
    );
    expect(await stepDone(scope, 'chart-of-accounts')).toBe(true);
  });

  it('opening balances need a posted opening journal or live books', async () => {
    const entity = await freshEntity();
    const scope = entity.scope;
    expect(await stepDone(scope, 'opening-balances')).toBe(false);

    const journalId = await seedId(
      scope,
      sql`INSERT INTO app.manual_journals
            (tenant_id, organization_id, number, seq, fiscal_year, kind, accounting_date, memo, status,
             prepared_by, posted_at)
          VALUES (${scope.tenantId}, ${scope.organizationId}, NULL, NULL, NULL, 'opening', '2026-07-17',
                  'Opening balances', 'draft', ${entity.userId}, NULL)
          RETURNING id`,
    );
    expect(await stepDone(scope, 'opening-balances')).toBe(false);

    // One opening journal per entity is allowed while it is draft or posted, so the same row is posted.
    await seed(
      scope,
      sql`UPDATE app.manual_journals
          SET number = 'MJ-2082/83-00001', seq = 1, fiscal_year = '2082/83', status = 'posted', posted_at = now()
          WHERE id = ${journalId}`,
    );
    expect(await stepDone(scope, 'opening-balances')).toBe(true);

    const live = await freshEntity();
    await seed(
      live.scope,
      sql`INSERT INTO app.gl_books
            (tenant_id, organization_id, state, opened_at, opened_by, books_start_date)
          VALUES (${live.scope.tenantId}, ${live.scope.organizationId}, 'live', now(), ${live.userId},
                  '2026-07-17')`,
    );
    expect(await stepDone(live.scope, 'opening-balances')).toBe(true);
  });

  it("holidays and leave types need this year's holidays published and an active leave type", async () => {
    const entity = await freshEntity();
    const scope = entity.scope;
    expect(await stepDone(scope, 'holidays-leave-types')).toBe(false);

    const calendarId = await seedId(
      scope,
      sql`INSERT INTO app.work_calendars (tenant_id, organization_id, name, is_default)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'Company calendar', true)
          RETURNING id`,
    );
    await seed(
      scope,
      sql`INSERT INTO app.holiday_years
            (tenant_id, organization_id, calendar_id, bs_year, status, published_at, published_by)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${calendarId}, ${thisBsYear}, 'published',
                  now(), ${entity.userId})`,
    );
    expect(await stepDone(scope, 'holidays-leave-types')).toBe(false);

    await seed(
      scope,
      sql`INSERT INTO app.leave_types (tenant_id, organization_id, key, name, status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'annual', 'Annual leave', 'draft')`,
    );
    expect(await stepDone(scope, 'holidays-leave-types')).toBe(false);

    const other = await freshEntity();
    const otherCalendarId = await seedId(
      other.scope,
      sql`INSERT INTO app.work_calendars (tenant_id, organization_id, name, is_default)
          VALUES (${other.scope.tenantId}, ${other.scope.organizationId}, 'Company calendar', true)
          RETURNING id`,
    );
    await seed(
      other.scope,
      sql`INSERT INTO app.holiday_years
            (tenant_id, organization_id, calendar_id, bs_year, status, published_at, published_by)
          VALUES (${other.scope.tenantId}, ${other.scope.organizationId}, ${otherCalendarId},
                  ${thisBsYear - 1}, 'published', now(), ${other.userId})`,
    );
    await seed(
      other.scope,
      sql`INSERT INTO app.leave_types (tenant_id, organization_id, key, name, status)
          VALUES (${other.scope.tenantId}, ${other.scope.organizationId}, 'annual', 'Annual leave', 'active')`,
    );
    expect(await stepDone(other.scope, 'holidays-leave-types')).toBe(false);

    await seed(
      other.scope,
      sql`INSERT INTO app.holiday_years
            (tenant_id, organization_id, calendar_id, bs_year, status, published_at, published_by)
          VALUES (${other.scope.tenantId}, ${other.scope.organizationId}, ${otherCalendarId},
                  ${thisBsYear}, 'published', now(), ${other.userId})`,
    );
    expect(await stepDone(other.scope, 'holidays-leave-types')).toBe(true);
  });

  it('warehouses need one active warehouse', async () => {
    const entity = await freshEntity();
    const scope = entity.scope;
    expect(await stepDone(scope, 'warehouses')).toBe(false);

    await seed(
      scope,
      sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, status, retired_at)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'OLD', 'Old store', 'retired', now())`,
    );
    expect(await stepDone(scope, 'warehouses')).toBe(false);

    await seed(
      scope,
      sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, status, retired_at)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'MAIN', 'Main store', 'active', NULL)`,
    );
    expect(await stepDone(scope, 'warehouses')).toBe(true);
  });
});

const STEP_KEYS = [
  'company-profile',
  'currencies',
  'tax-codes',
  'numbering',
  'departments',
  'workflows',
  'chart-of-accounts',
  'opening-balances',
  'holidays-leave-types',
  'warehouses',
];

async function seedAllSetupConditions(entity: { scope: TxScope; userId: string }): Promise<void> {
  const scope = entity.scope;
  await seedSetting(scope, 'entity.profile', 1, {
    ...EMPTY_COMPANY_PROFILE,
    displayName: 'Acme',
    logoDocumentId: randomUUID(),
  });
  await seedSetting(scope, 'entity.address', 1, { line1: 'Putalisadak' });
  for (const currency of ['INR', 'USD'] as const) {
    await seed(
      scope,
      sql`INSERT INTO app.fx_rates (tenant_id, currency, rate_npr, rate_date)
          VALUES (${scope.tenantId}, ${currency}, '1.600000', '2026-07-17')`,
    );
  }
  await seed(
    scope,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from, effective_to)
        VALUES (${scope.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01', NULL)`,
  );
  await seed(
    scope,
    sql`INSERT INTO app.number_series (tenant_id, organization_id, key, fiscal_year, prefix)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'memo', '2082/83', 'MEMO')`,
  );
  await seed(
    scope,
    sql`INSERT INTO app.departments (tenant_id, organization_id, name, status, retired_at)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'Operations', 'active', NULL)`,
  );
  const defId = await seedId(
    scope,
    sql`INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'test_memo', 'Test memo approval', 'test_memo')
        RETURNING id`,
  );
  const verId = await seedId(
    scope,
    sql`INSERT INTO app.workflow_versions
          (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${defId}, 1, 'published', '{}'::jsonb, now(), NULL)
        RETURNING id`,
  );
  await seed(
    scope,
    sql`UPDATE app.workflow_definitions SET current_version_id = ${verId} WHERE id = ${defId}`,
  );
  const accountId = await seedId(
    scope,
    sql`INSERT INTO app.gl_accounts
          (tenant_id, organization_id, code, name, type, normal_side, effective_from, status, retired_at)
        VALUES (${scope.tenantId}, ${scope.organizationId}, '1000', 'Cash', 'asset', 'debit',
                '2026-07-17', 'active', NULL)
        RETURNING id`,
  );
  for (const role of GL_ACCOUNT_ROLES.filter((r) => r.required)) {
    await seed(
      scope,
      sql`INSERT INTO app.gl_account_roles
            (tenant_id, organization_id, role_key, gl_account_id, effective_from)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${role.key}, ${accountId}, '2026-07-17')`,
    );
  }
  await seed(
    scope,
    sql`INSERT INTO app.manual_journals
          (tenant_id, organization_id, number, seq, fiscal_year, kind, accounting_date, memo, status,
           prepared_by, posted_at)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'MJ-2082/83-00001', 1, '2082/83', 'opening',
                '2026-07-17', 'Opening balances', 'posted', ${entity.userId}, now())`,
  );
  const calendarId = await seedId(
    scope,
    sql`INSERT INTO app.work_calendars (tenant_id, organization_id, name, is_default)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'Company calendar', true)
        RETURNING id`,
  );
  await seed(
    scope,
    sql`INSERT INTO app.holiday_years
          (tenant_id, organization_id, calendar_id, bs_year, status, published_at, published_by)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${calendarId}, ${thisBsYear}, 'published',
                now(), ${entity.userId})`,
  );
  await seed(
    scope,
    sql`INSERT INTO app.leave_types (tenant_id, organization_id, key, name, status)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'annual', 'Annual leave', 'active')`,
  );
  await seed(
    scope,
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, status, retired_at)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'MAIN', 'Main store', 'active', NULL)`,
  );
}

describe('setup status', () => {
  it("reads only the acting entity's rows", async () => {
    const a = await freshEntity();
    await seed(
      a.scope,
      sql`INSERT INTO app.departments (tenant_id, organization_id, name, status, retired_at)
          VALUES (${a.scope.tenantId}, ${a.scope.organizationId}, 'Operations', 'active', NULL)`,
    );
    await seed(
      a.scope,
      sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, status, retired_at)
          VALUES (${a.scope.tenantId}, ${a.scope.organizationId}, 'MAIN', 'Main store', 'active', NULL)`,
    );
    const b = await freshEntity();

    const statusB = await service.status(b.scope);
    const doneOf = (status: typeof statusB, key: string) =>
      status.steps.find((step) => step.key === key)?.done;
    expect(doneOf(statusB, 'departments')).toBe(false);
    expect(doneOf(statusB, 'warehouses')).toBe(false);

    const statusA = await service.status(a.scope);
    expect(doneOf(statusA, 'departments')).toBe(true);
    expect(doneOf(statusA, 'warehouses')).toBe(true);
  });

  it('answers the ten steps in order and is done only when all are', async () => {
    const entity = await freshEntity();
    const before = await service.status(entity.scope);
    expect(before.steps.map((s) => s.key)).toEqual(STEP_KEYS);
    expect(before.done).toBe(false);

    await seedAllSetupConditions(entity);
    const after = await service.status(entity.scope);
    expect(after.done).toBe(true);
    expect(after.steps.every((s) => s.done)).toBe(true);
  });
});
