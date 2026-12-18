import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { openingItemImports } from './schema/gl-opening.js';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  inFixtureTx,
} from './testing/fixtures.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
} from './testing/schema-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0640_opening_item_imports.sql', import.meta.url),
  'utf8',
);

const SHAPE_OPTIONS = { includeColumnTypes: false, alterMode: 'existing' } as const;

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
  userId: string;
}

const inTx = <T>(pool: Pool, scope: Scope, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inFixtureTx(pool, { ...scope, actor: { id: 'system:gl-opening-schema-test' } }, fn);

async function newScope(): Promise<Scope> {
  const entity = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, {
    tenantId: entity.tenantId,
    organizationId: entity.organizationId,
    idpOrgId: entity.idpOrgId,
  });
  return { ...entity, userId };
}

async function insertJournal(
  scope: Scope,
  options: { id?: string; status?: string; reversesManualJournalId?: string | null } = {},
): Promise<string> {
  const id = options.id ?? randomUUID();
  await inTx(owner, scope, async (client) => {
    await client.query(
      `INSERT INTO app.manual_journals
         (id, tenant_id, organization_id, kind, accounting_date, memo, status, prepared_by, reverses_manual_journal_id)
       VALUES ($1, $2, $3, 'opening', DATE '2026-07-16', 'Opening balances', $4, $5, $6)`,
      [
        id,
        scope.tenantId,
        scope.organizationId,
        options.status ?? 'draft',
        scope.userId,
        options.reversesManualJournalId ?? null,
      ],
    );
  });
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:gl-opening-schema-test'],
    ['bos.correlation_id', 'gl-opening-schema-test'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0640 opening item imports and the opening-journal index', () => {
  it('opening_item_imports has its keys, checks, audit and tenant rule', async () => {
    const parsed =
      parseSql(SQL_TEXT, SHAPE_OPTIONS).get('opening_item_imports') ?? emptyTableShape();
    expect(getTableConfig(openingItemImports).schema).toBe('app');
    expect(sortedTableShape(drizzleShape(openingItemImports, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(parsed),
    );
    const constraintNames = [
      ...parsed.names.foreignKey,
      ...parsed.names.unique,
      ...parsed.names.check,
    ].map((entry) => entry.split(' ')[0] ?? '');
    expect(constraintNames).toEqual(
      expect.arrayContaining([
        'opening_item_imports_tenant_id_tenants_id_fk',
        'opening_item_imports_tenant_org_fk',
        'opening_item_imports_tenant_org_id_unique',
        'opening_item_imports_status_check',
        'opening_item_imports_created_by_user_fk',
        'opening_item_imports_committed_by_user_fk',
        'opening_item_imports_file_name_check',
        'opening_item_imports_counts_check',
        'opening_item_imports_rows_check',
        'opening_item_imports_committed_check',
      ]),
    );
    expect(SQL_TEXT).toContain("SELECT audit.attach('app.opening_item_imports')");
    expect(SQL_TEXT).toContain("SELECT app.enable_tenant_rls('app.opening_item_imports')");
    expect(SQL_TEXT).toContain('opening_item_imports_tenant_org_created_idx');
    expect(SQL_TEXT).toContain('manual_journals_tenant_org_opening_unique');

    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);

    const scope = await newScope();
    await expect(
      inTx(owner, scope, (client) =>
        client.query(
          `INSERT INTO app.opening_item_imports
             (tenant_id, organization_id, status, file_name, row_count, valid_count, error_count, rows, created_by)
           VALUES ($1, $2, 'committed', 'opening.csv', 0, 0, 0, '[]'::jsonb, $3)`,
          [scope.tenantId, scope.organizationId, scope.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'opening_item_imports_committed_check' });
    await expect(
      inTx(owner, scope, (client) =>
        client.query(
          `INSERT INTO app.opening_item_imports
             (tenant_id, organization_id, file_name, row_count, valid_count, error_count, rows, created_by)
           VALUES ($1, $2, 'opening.csv', 1, 0, 0, '[]'::jsonb, $3)`,
          [scope.tenantId, scope.organizationId, scope.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'opening_item_imports_counts_check' });
  });

  it('a second live opening journal is refused', async () => {
    const scope = await newScope();
    const first = await insertJournal(scope);
    await expect(insertJournal(scope)).rejects.toMatchObject({
      code: '23505',
      constraint: 'manual_journals_tenant_org_opening_unique',
    });

    await inTx(owner, scope, (client) =>
      client.query(`UPDATE app.manual_journals SET status = 'discarded' WHERE id = $1`, [first]),
    );
    const replacement = await insertJournal(scope);
    await expect(
      insertJournal(scope, { reversesManualJournalId: replacement }),
    ).resolves.toBeDefined();
  });

  it('open items accept the opening source types on the right side only', async () => {
    const scope = await newScope();
    const customer = await createParty(app, { tenantId: scope.tenantId, kind: 'customer' });
    const vendor = await createParty(app, { tenantId: scope.tenantId, kind: 'vendor' });
    const insert = (side: string, sourceType: string, partyId: string) =>
      inTx(app, scope, (client) =>
        client.query(
          `INSERT INTO app.open_items
             (tenant_id, organization_id, side, direction, customer_party_id, vendor_party_id,
              source_type, source_id, currency, amount, amount_npr, fx_rate, document_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'NPR', 10, 10, 1, '2026-06-01')`,
          [
            scope.tenantId,
            scope.organizationId,
            side,
            side === 'receivable' ? 'debit' : 'credit',
            side === 'receivable' ? partyId : null,
            side === 'payable' ? partyId : null,
            sourceType,
            randomUUID(),
          ],
        ),
      );

    await expect(
      insert('receivable', 'opening_receivable', customer.partyId),
    ).resolves.toBeDefined();
    await expect(insert('payable', 'opening_receivable', vendor.partyId)).rejects.toMatchObject({
      constraint: 'open_items_source_side_check',
    });
    await expect(insert('payable', 'opening_payable', vendor.partyId)).resolves.toBeDefined();
  });
});
