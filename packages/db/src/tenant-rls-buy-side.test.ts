// Migration 0315 (X-T08): row-level security on the 55 buy-side, project and work-board tables. Isolation is
// proven as bos_app, the role the API runs as; the owner appears only to show it still sees every tenant.
// Run with: pnpm --filter @bos/db exec vitest run src/tenant-rls-buy-side.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RLS_PENDING } from './check-rls.js';
import { createTwoTenants, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const BUY_SIDE_TABLES: readonly string[] = [
  'app.vendors',
  'app.vendor_contacts',
  'app.vendor_contact_phones',
  'app.vendor_bank_accounts',
  'app.vendor_accounts',
  'app.purchase_requests',
  'app.purchase_request_lines',
  'app.rfqs',
  'app.rfq_vendors',
  'app.vendor_quotations',
  'app.vendor_quotation_lines',
  'app.vendor_quotation_submissions',
  'app.vendor_comparison_scores',
  'app.purchase_orders',
  'app.purchase_order_versions',
  'app.purchase_order_lines',
  'app.receipts',
  'app.receipt_lines',
  'app.receipt_serials',
  'app.vendor_bills',
  'app.vendor_bill_submissions',
  'app.vendor_bill_lines',
  'app.match_results',
  'app.match_exceptions',
  'app.payment_requests',
  'app.payment_request_lines',
  'app.project_settings',
  'app.projects',
  'app.project_handovers',
  'app.project_team_members',
  'app.project_closure_checklists',
  'app.project_budgets',
  'app.project_budget_lines',
  'app.project_milestones',
  'app.project_deliverables',
  'app.employee_cost_rates',
  'app.timesheet_entries',
  'app.project_change_requests',
  'app.uat_sessions',
  'app.uat_test_cases',
  'app.uat_waivers',
  'app.uat_observations',
  'app.uat_waiver_observations',
  'app.project_portal_comments',
  'app.project_shared_documents',
  'app.pm_states',
  'app.pm_labels',
  'app.pm_cycles',
  'app.pm_work_items',
  'app.pm_work_item_assignees',
  'app.pm_work_item_labels',
  'app.pm_work_item_relations',
  'app.pm_cycle_work_items',
  'app.pm_work_item_comments',
  'app.pm_saved_views',
];

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let a: TenantWithEntity;
let b: TenantWithEntity;
let settingsA: string;
let settingsB: string;

/** Runs fn in one transaction that sets the seven bos.* settings inFixtureTx sets, for `scope`. */
async function inTenant<T>(
  pool: Pool,
  scope: { tenantId: string; organizationId: string },
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const settings: Record<string, string> = {
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:rls-buy-side-test',
      'bos.correlation_id': `rls-buy-side:${randomUUID()}`,
      'bos.ip': '',
      'bos.user_agent': '',
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
    };
    for (const [key, value] of Object.entries(settings)) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
  ({ a, b } = await createTwoTenants(owner));
  const seed = async (x: TenantWithEntity): Promise<string> => {
    const { rows } = await inTenant(owner, x, (c) =>
      c.query<{ id: string }>(
        'INSERT INTO app.project_settings (tenant_id, organization_id) VALUES ($1, $2) RETURNING id',
        [x.tenantId, x.organizationId],
      ),
    );
    return rows[0]!.id;
  };
  settingsA = await seed(a);
  settingsB = await seed(b);
});

afterAll(async () => {
  await Promise.all([owner?.end(), app?.end()]);
  await testDb?.drop();
});

describe('buy-side tables under row-level security (0315)', () => {
  it.each(BUY_SIDE_TABLES)(
    'B1 every buy-side table has the tenant policy and is not forced: %s',
    async (table) => {
      const { rows: rel } = await owner.query<{
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        'SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c WHERE c.oid = $1::regclass',
        [table],
      );
      expect(rel).toEqual([{ relrowsecurity: true, relforcerowsecurity: false }]);
      const { rows: policies } = await owner.query<{ polname: string; qual: string; chk: string }>(
        'SELECT polname, pg_get_expr(polqual, polrelid) AS qual, pg_get_expr(polwithcheck, polrelid) AS chk FROM pg_policy WHERE polrelid = $1::regclass',
        [table],
      );
      expect(policies.map((p) => p.polname)).toEqual(['tenant_isolation']);
      const [policy] = policies;
      for (const expr of [policy?.qual, policy?.chk]) {
        expect(expr).toContain('tenant_id');
        expect(expr).toContain('current_tenant_id()');
      }
    },
  );

  it("B2 with tenant A set, the app role sees only A's project settings", async () => {
    const { rows } = await inTenant(app, a, (c) =>
      c.query<{ id: string }>(
        'SELECT id FROM app.project_settings WHERE tenant_id = ANY($1::uuid[])',
        [[a.tenantId, b.tenantId]],
      ),
    );
    expect(rows.map((r) => r.id)).toEqual([settingsA]);
  });

  it('B3 with no tenant set, the app role sees no buy-side row', async () => {
    for (const table of [
      'app.project_settings',
      'app.vendors',
      'app.purchase_orders',
      'app.timesheet_entries',
    ]) {
      const { rows } = await app.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows, table).toEqual([{ n: 0 }]);
    }
  });

  it('B4 the app role cannot write a row of another tenant', async () => {
    const updated = await inTenant(app, a, (c) =>
      c.query('UPDATE app.project_settings SET workday_hours = 7 WHERE id = $1 RETURNING id', [
        settingsB,
      ]),
    );
    expect(updated.rowCount).toBe(0);

    await expect(
      inTenant(app, a, (c) =>
        c.query('INSERT INTO app.project_settings (tenant_id, organization_id) VALUES ($1, $2)', [
          b.tenantId,
          b.organizationId,
        ]),
      ),
    ).rejects.toMatchObject({
      code: '42501',
      message: expect.stringContaining('row-level security') as unknown,
    });
  });

  it("B5 the owner still sees both tenants' rows", async () => {
    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.project_settings WHERE id = ANY($1::uuid[])',
      [[settingsA, settingsB]],
    );
    expect(rows).toEqual([{ n: 2 }]);
  });

  it('B6 the migration names exactly the buy-side tables, in a form the probe detects', () => {
    let sql = '';
    try {
      sql = readFileSync(
        new URL('../migrations/0315_tenant_rls_buy_side_delivery.sql', import.meta.url),
        'utf8',
      );
    } catch {
      // A missing file leaves no name, which the assertion below reports.
    }
    const named = [...sql.matchAll(/app\.enable_tenant_rls\(\s*'([a-z_]+\.[a-z0-9_]+)'/g)].map(
      (m) => m[1],
    );
    expect(named).toEqual(BUY_SIDE_TABLES);
  });

  it('B7 no existing table is left pending', () => {
    expect(RLS_PENDING).toEqual([]);
  });

  it('B8 every table with a tenant column in app and audit has row-level security', async () => {
    const { rows } = await owner.query<{ name: string }>(
      `SELECT n.nspname || '.' || c.relname AS name
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('app', 'audit')
          AND c.relkind IN ('r', 'p')
          AND EXISTS (
            SELECT 1 FROM pg_attribute a
             WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped
          )
          AND NOT c.relrowsecurity
        ORDER BY 1`,
    );
    expect(rows).toEqual([]);
  });
});
