// 0650_payroll_runs (P7 unit F30) and src/schema/payroll-runs.ts. The Drizzle tables must describe the SQL: the same
// tables, columns, defaults, foreign keys, unique keys, indexes and checks. D2 proves the amount check, one live run,
// locked check and audit redaction; D3 proves the component-version guard.
// Run with: pnpm --filter @bos/db exec vitest run src/payroll-runs-schema.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { payrollExceptions, payrollRuns, payslipLines, payslips } from './schema/payroll-runs.js';
import { inFixtureTx } from './testing/fixtures.js';
import { createPayrollBase } from './testing/payroll-fixtures.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
  type SchemaShapeOptions,
} from './testing/schema-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0650_payroll_runs.sql', import.meta.url),
  'utf8',
);
const SQL_TEXT_0655 = readFileSync(
  new URL('../migrations/0655_payslip_publication.sql', import.meta.url),
  'utf8',
);
const SQL_TEXT_0660 = readFileSync(
  new URL('../migrations/0660_payslip_payout_links.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  payroll_runs: payrollRuns,
  payslips,
  payslip_lines: payslipLines,
  payroll_exceptions: payrollExceptions,
};

// payslips_paid_payout_fk is declared in SQL only (0660): payouts.ts imports this file, so the reverse import would
// be a cycle.
const SQL_ONLY_CONSTRAINTS = ['payslips_paid_payout_fk'];
const SHAPE_OPTIONS: SchemaShapeOptions = {
  includeColumnTypes: false,
  includeDefaults: true,
  alterMode: 'existing',
  sqlOnlyConstraints: SQL_ONLY_CONSTRAINTS,
};

const CONSTRAINT_NAMES = [
  'payroll_runs_tenant_id_tenants_id_fk',
  'payroll_runs_tenant_org_fk',
  'payroll_runs_tenant_org_id_unique',
  'payroll_runs_fiscal_period_fk',
  'payroll_runs_kind_check',
  'payroll_runs_input_register_fk',
  'payroll_runs_status_check',
  'payroll_runs_approval_request_fk',
  'payroll_runs_prepared_by_user_fk',
  'payroll_runs_version_check',
  'payroll_runs_tenant_org_period_kind_version_unique',
  'payroll_runs_run_version_check',
  'payroll_runs_locked_check',
  'payroll_runs_tenant_org_period_kind_live_unique',
  'payslips_tenant_id_tenants_id_fk',
  'payslips_tenant_org_fk',
  'payslips_tenant_org_id_unique',
  'payslips_run_fk',
  'payslips_employee_fk',
  'payslips_status_check',
  'payslips_tenant_run_employee_unique',
  'payslips_amounts_check',
  'payslips_tenant_org_employee_idx',
  'payslip_lines_tenant_id_tenants_id_fk',
  'payslip_lines_tenant_org_fk',
  'payslip_lines_tenant_org_id_unique',
  'payslip_lines_payslip_fk',
  'payslip_lines_component_fk',
  'payslip_lines_component_version_fk',
  'payslip_lines_tenant_org_payslip_component_unique',
  'payroll_exceptions_tenant_id_tenants_id_fk',
  'payroll_exceptions_tenant_org_fk',
  'payroll_exceptions_tenant_org_id_unique',
  'payroll_exceptions_run_fk',
  'payroll_exceptions_employee_fk',
  'payroll_exceptions_resolved_by_user_fk',
  'payroll_exceptions_code_check',
  'payroll_exceptions_severity_check',
  'payroll_exceptions_tenant_org_run_idx',
];

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

const inTx = inFixtureTx;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0650_payroll_runs and src/schema/payroll-runs.ts', () => {
  const parsed = parseSql(`${SQL_TEXT}\n${SQL_TEXT_0655}\n${SQL_TEXT_0660}`, SHAPE_OPTIONS);

  it('D1 drizzle tables match 0650', async () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema).toBe('app');
      expect(sortedTableShape(drizzleShape(table, SHAPE_OPTIONS))).toEqual(
        sortedTableShape(parsed.get(name) ?? emptyTableShape(true)),
      );
    }
    const allNames = [...parsed.values()].flatMap((shape) => [
      ...shape.names.foreignKey.map((n) => n.split(' ')[0] ?? ''),
      ...shape.names.unique.map((n) => n.split(' ')[0] ?? ''),
      ...shape.names.check,
      ...shape.names.index.map((n) => n.split(' ')[0] ?? ''),
    ]);
    for (const name of CONSTRAINT_NAMES) expect(allNames, name).toContain(name);
    expect(SQL_TEXT).toContain(`SELECT audit.attach('app.payroll_runs', ARRAY['totals']);`);
    expect(SQL_TEXT).toContain(
      `SELECT audit.attach('app.payslips', ARRAY['gross', 'deductions', 'net']);`,
    );
    expect(SQL_TEXT).toContain(
      `SELECT audit.attach('app.payslip_lines', ARRAY['inputs', 'amount']);`,
    );
    expect(SQL_TEXT).toContain(`SELECT audit.attach('app.payroll_exceptions');`);
    for (const table of Object.keys(DRIZZLE)) {
      expect(SQL_TEXT).toContain(`SELECT app.enable_tenant_rls('app.${table}');`);
    }
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    await expect(checkRls(owner)).resolves.toEqual([]);
  });
});

interface Base extends Scope {
  idpOrgId: string;
  userId: string;
  fiscalPeriodId: string;
  attendancePeriodId: string;
  registerId: string;
  employeeId: string;
  componentId: string;
  versionId: string;
}

async function base(month: number, start: string, end: string): Promise<Base> {
  const b = await createPayrollBase(app, {
    month,
    start,
    end,
    includeEmployee: true,
    includeComponent: true,
  });
  return {
    ...b,
    employeeId: b.employeeId!,
    componentId: b.componentId!,
    versionId: b.versionId!,
  };
}

async function insertRun(
  b: Base,
  overrides: {
    runVersion?: number;
    status?: string;
    kind?: string;
    lockedAt?: string | null;
  } = {},
): Promise<string> {
  const { rows } = await inTx(app, b, (c) =>
    c.query<{ id: string }>(
      `INSERT INTO app.payroll_runs
         (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
          input_register_id, input_register_version, status, prepared_by, locked_at)
       VALUES ($1, $2, $3, $4, $5, false, $6, 1, $7, $8, $9) RETURNING id`,
      [
        b.tenantId,
        b.organizationId,
        b.fiscalPeriodId,
        overrides.runVersion ?? 1,
        overrides.kind ?? 'regular',
        b.registerId,
        overrides.status ?? 'draft',
        b.userId,
        overrides.lockedAt === undefined
          ? (overrides.status ?? 'draft') === 'locked'
            ? new Date().toISOString()
            : null
          : overrides.lockedAt,
      ],
    ),
  );
  return rows[0]!.id;
}

describe('payroll runs on a migrated database', () => {
  it('D2 the database refuses bad payroll rows and keeps amounts out of audit', async () => {
    const b = await base(1, '2026-11-17', '2026-12-16');
    const runId = await insertRun(b);
    await expect(insertRun(b, { runVersion: 2 })).rejects.toMatchObject({
      code: '23505',
      constraint: 'payroll_runs_tenant_org_period_kind_live_unique',
    });
    await expect(insertRun(b, { runVersion: 2, status: 'cancelled' })).resolves.toBeDefined();
    const lockedBase = await base(2, '2026-12-17', '2027-01-15');
    await expect(insertRun(lockedBase, { status: 'locked', lockedAt: null })).rejects.toMatchObject(
      {
        code: '23514',
        constraint: 'payroll_runs_locked_check',
      },
    );

    await expect(
      inTx(app, b, (c) =>
        c.query(
          `INSERT INTO app.payslips (tenant_id, organization_id, run_id, employee_id, gross, deductions, net)
           VALUES ($1, $2, $3, $4, 100.00, 10.00, 95.00)`,
          [b.tenantId, b.organizationId, runId, b.employeeId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payslips_amounts_check' });

    const payroll = await inTx(app, b, (c) =>
      c.query<{ id: string }>(
        `INSERT INTO app.payslips (tenant_id, organization_id, run_id, employee_id, gross, deductions, net)
         VALUES ($1, $2, $3, $4, 123456.78, 0, 123456.78) RETURNING id`,
        [b.tenantId, b.organizationId, runId, b.employeeId],
      ),
    );
    const payslipId = payroll.rows[0]!.id;
    const { rows } = await owner.query<{ after_text: string }>(
      `SELECT after::text AS after_text FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'payslips' AND entity_id = $2`,
      [b.tenantId, payslipId],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.after_text).not.toContain('123456.78');
  });

  it('D3 a component version used by a locked run is frozen', async () => {
    const b = await base(2, '2026-12-17', '2027-01-15');
    const runId = await insertRun(b, { status: 'locked', lockedAt: new Date().toISOString() });
    await inTx(app, b, async (c) => {
      const p = await c.query<{ id: string }>(
        `INSERT INTO app.payslips (tenant_id, organization_id, run_id, employee_id, gross, deductions, net)
         VALUES ($1, $2, $3, $4, 100.00, 0, 100.00) RETURNING id`,
        [b.tenantId, b.organizationId, runId, b.employeeId],
      );
      await c.query(
        `INSERT INTO app.payslip_lines
           (tenant_id, organization_id, payslip_id, component_id, component_version_id, inputs, amount)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, 100.00)`,
        [b.tenantId, b.organizationId, p.rows[0]!.id, b.componentId, b.versionId],
      );
    });
    const unused = await inTx(app, b, async (c) => {
      const comp = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_components
           (tenant_id, organization_id, code, name, kind, calc, sort)
         VALUES ($1, $2, $3, 'Other', 'earning', 'fixed', 20) RETURNING id`,
        [b.tenantId, b.organizationId, `OTHER_${randomUUID().slice(0, 6).toUpperCase()}`],
      );
      return await c.query<{ id: string }>(
        `INSERT INTO app.payroll_component_versions
           (tenant_id, organization_id, component_id, effective_from, is_example, created_by)
         VALUES ($1, $2, $3, '2026-07-17', false, $4) RETURNING id`,
        [b.tenantId, b.organizationId, comp.rows[0]!.id, b.userId],
      );
    });
    await expect(
      inTx(app, b, (c) =>
        c.query(`UPDATE app.payroll_component_versions SET formula = 'x' WHERE id = $1`, [
          b.versionId,
        ]),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_component_versions_frozen',
    });
    await expect(
      inTx(app, b, (c) =>
        c.query(`DELETE FROM app.payroll_component_versions WHERE id = $1`, [b.versionId]),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_component_versions_frozen',
    });
    await expect(
      inTx(app, b, (c) =>
        c.query(
          `UPDATE app.payroll_component_versions SET effective_to = '2027-01-15' WHERE id = $1`,
          [b.versionId],
        ),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'payroll_component_versions_frozen',
    });
    await expect(
      inTx(app, b, (c) =>
        c.query(
          `UPDATE app.payroll_component_versions SET effective_to = '2027-01-16' WHERE id = $1`,
          [b.versionId],
        ),
      ),
    ).resolves.toBeDefined();
    await expect(
      inTx(app, b, (c) =>
        c.query(`UPDATE app.payroll_component_versions SET formula = 'x' WHERE id = $1`, [
          unused.rows[0]!.id,
        ]),
      ),
    ).resolves.toBeDefined();

    const draft = await base(3, '2027-01-16', '2027-02-14');
    const draftRunId = await insertRun(draft);
    await inTx(app, draft, async (c) => {
      const p = await c.query<{ id: string }>(
        `INSERT INTO app.payslips (tenant_id, organization_id, run_id, employee_id, gross, deductions, net)
         VALUES ($1, $2, $3, $4, 100.00, 0, 100.00) RETURNING id`,
        [draft.tenantId, draft.organizationId, draftRunId, draft.employeeId],
      );
      await c.query(
        `INSERT INTO app.payslip_lines
           (tenant_id, organization_id, payslip_id, component_id, component_version_id, inputs, amount)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, 100.00)`,
        [draft.tenantId, draft.organizationId, p.rows[0]!.id, draft.componentId, draft.versionId],
      );
    });
    await expect(
      inTx(app, draft, (c) =>
        c.query(`UPDATE app.payroll_component_versions SET formula = 'x' WHERE id = $1`, [
          draft.versionId,
        ]),
      ),
    ).resolves.toBeDefined();
  });
});
