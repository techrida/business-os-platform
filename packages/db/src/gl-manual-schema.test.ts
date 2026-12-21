import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { createStaffUser, createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import {
  drizzleShape,
  parseSql,
  sortedTableShape,
  type TableShape,
} from './testing/schema-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

// Use the package-root source entry because @bos/db has no runtime dependency on @bos/contracts.
import {
  MANUAL_JOURNAL_KINDS as CONTRACT_MANUAL_JOURNAL_KINDS,
  MANUAL_JOURNAL_STATUSES as CONTRACT_MANUAL_JOURNAL_STATUSES,
} from '../../contracts/src/index.js';
import {
  manualJournalLines,
  MANUAL_JOURNAL_KINDS,
  MANUAL_JOURNAL_STATUSES,
  manualJournals,
} from './schema/gl-manual.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0600_manual_journals.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  manual_journals: manualJournals,
  manual_journal_lines: manualJournalLines,
};

const EXPECTED_CONSTRAINTS = [
  'manual_journals_tenant_id_tenants_id_fk',
  'manual_journals_tenant_org_fk',
  'manual_journals_tenant_org_id_unique',
  'manual_journals_kind_check',
  'manual_journals_status_check',
  'manual_journals_reverses_manual_journal_fk',
  'manual_journals_approval_request_fk',
  'manual_journals_prepared_by_user_fk',
  'manual_journals_version_check',
  'manual_journals_tenant_org_number_unique',
  'manual_journals_tenant_org_fy_seq_unique',
  'manual_journals_tenant_reverses_unique',
  'manual_journals_memo_check',
  'manual_journals_number_complete_check',
  'manual_journals_number_format_check',
  'manual_journals_number_status_check',
  'manual_journals_posted_check',
  'manual_journal_lines_tenant_id_tenants_id_fk',
  'manual_journal_lines_tenant_org_fk',
  'manual_journal_lines_tenant_org_id_unique',
  'manual_journal_lines_manual_journal_fk',
  'manual_journal_lines_gl_account_fk',
  'manual_journal_lines_side_check',
  'manual_journal_lines_project_fk',
  'manual_journal_lines_cost_center_fk',
  'manual_journal_lines_department_fk',
  'manual_journal_lines_tenant_org_journal_line_no_unique',
  'manual_journal_lines_customer_party_fk',
  'manual_journal_lines_vendor_party_fk',
  'manual_journal_lines_amount_check',
  'manual_journal_lines_fx_rate_check',
  'manual_journal_lines_currency_check',
  'manual_journal_lines_line_no_check',
];

const SQL_ONLY_CONSTRAINTS = [
  'manual_journal_lines_project_fk',
  'manual_journal_lines_cost_center_fk',
  'manual_journal_lines_department_fk',
  'manual_journal_lines_customer_party_fk',
  'manual_journal_lines_vendor_party_fk',
];

const SHAPE_OPTIONS = { includeColumnTypes: false } as const;
const DRIZZLE_MATCH_OPTIONS = {
  includeColumnTypes: false,
  sqlOnlyForeignKeys: SQL_ONLY_CONSTRAINTS,
} as const;

const constraintNamesOf = (shape: TableShape): string[] =>
  [...shape.names.foreignKey, ...shape.names.unique, ...shape.names.check].map(
    (entry) => entry.split(' ')[0] ?? '',
  );

describe('manual journal contracts and schema', () => {
  const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);
  const parsedForDrizzle = parseSql(SQL_TEXT, DRIZZLE_MATCH_OPTIONS);

  it('keeps the database enum copies equal to the contracts package exports', () => {
    expect(MANUAL_JOURNAL_KINDS).toEqual(CONTRACT_MANUAL_JOURNAL_KINDS);
    expect(MANUAL_JOURNAL_STATUSES).toEqual(CONTRACT_MANUAL_JOURNAL_STATUSES);
  });

  it('creates the two tables with every named constraint from 0600', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    const constraints = [...parsed.values()].flatMap(constraintNamesOf).sort();
    expect(constraints).toEqual([...EXPECTED_CONSTRAINTS].sort());
  });

  it.each(Object.keys(DRIZZLE))(
    '%s matches the migration columns, constraints, and indexes',
    (name) => {
      const table = DRIZZLE[name];
      if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
      expect(getTableConfig(table).schema).toBe('app');
      const sqlShape = parsedForDrizzle.get(name);
      if (sqlShape === undefined) throw new Error(`no SQL table for ${name}`);
      expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS))).toEqual(
        sortedTableShape(sqlShape),
      );
    },
  );

  it('leaves only the five dimension and party foreign keys SQL-only', () => {
    const lineShape = parsed.get('manual_journal_lines');
    const lineConstraints = lineShape ? constraintNamesOf(lineShape) : [];
    expect(
      lineConstraints.filter((constraint) => SQL_ONLY_CONSTRAINTS.includes(constraint)).sort(),
    ).toEqual([...SQL_ONLY_CONSTRAINTS].sort());
  });

  it('audits and enables tenant RLS on both tables', () => {
    const tables = Object.keys(DRIZZLE).sort();
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'/g)]
      .map((match) => match[1] ?? '')
      .sort();
    const rls = [...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'/g)]
      .map((match) => match[1] ?? '')
      .sort();
    expect(attached).toEqual(tables);
    expect(rls).toEqual(tables);
  });
});

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

const inTx = <T>(pool: Pool, scope: Scope, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inFixtureTx(pool, { ...scope, actor: { id: 'system:gl-manual-schema-test' } }, fn);

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('manual journal constraints on a migrated database', () => {
  it('passes the tenancy, audit, and RLS checks', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('refuses a posted journal without posted_at', async () => {
    const tenant = await createTenantWithEntity(app);
    const { userId } = await createStaffUser(app, tenant);

    await expect(
      inTx(app, tenant, (client) =>
        client.query(
          `INSERT INTO app.manual_journals
             (tenant_id, organization_id, number, seq, fiscal_year, kind, accounting_date, memo, status, prepared_by)
           VALUES ($1, $2, 'MJ-2026/27-00001', 1, '2026/27', 'adjustment', '2026-12-14', 'Adjustment', 'posted', $3)`,
          [tenant.tenantId, tenant.organizationId, userId],
        ),
      ),
    ).rejects.toMatchObject({ constraint: 'manual_journals_posted_check' });
  });

  it('refuses a line with a zero amount', async () => {
    const tenant = await createTenantWithEntity(app);
    const { userId } = await createStaffUser(app, tenant);
    const journal = await inTx(app, tenant, (client) =>
      client.query<{ id: string }>(
        `INSERT INTO app.manual_journals (tenant_id, organization_id, kind, accounting_date, memo, prepared_by)
         VALUES ($1, $2, 'adjustment', '2026-12-14', 'Adjustment', $3)
         RETURNING id`,
        [tenant.tenantId, tenant.organizationId, userId],
      ),
    );
    const account = await inTx(app, tenant, (client) =>
      client.query<{ id: string }>(
        `INSERT INTO app.gl_accounts
           (tenant_id, organization_id, code, name, type, normal_side, effective_from)
         VALUES ($1, $2, '6100', 'Operating expense', 'expense', 'debit', '2000-01-01')
         RETURNING id`,
        [tenant.tenantId, tenant.organizationId],
      ),
    );

    await expect(
      inTx(app, tenant, (client) =>
        client.query(
          `INSERT INTO app.manual_journal_lines
             (tenant_id, organization_id, manual_journal_id, line_no, gl_account_id, side, currency, amount, fx_rate, amount_npr)
           VALUES ($1, $2, $3, 1, $4, 'debit', 'NPR', 0, 1, 0)`,
          [tenant.tenantId, tenant.organizationId, journal.rows[0]!.id, account.rows[0]!.id],
        ),
      ),
    ).rejects.toMatchObject({ constraint: 'manual_journal_lines_amount_check' });
  });
});
