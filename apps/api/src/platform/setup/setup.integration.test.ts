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

const service = new SetupService(db);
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
