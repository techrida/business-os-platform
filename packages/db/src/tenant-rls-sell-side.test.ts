// Migration 0314 (X-T07): row-level security on the 46 sell-side tables. Isolation is proven as bos_app, the role
// the API runs as; the owner appears only to show it still sees every tenant.
// Run with: pnpm --filter @bos/db exec vitest run src/tenant-rls-sell-side.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTwoTenants, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SELL_SIDE_TABLES: readonly string[] = [
  'app.customers',
  'app.customer_contacts',
  'app.customer_contact_phones',
  'app.verification_cases',
  'app.party_accounts',
  'app.lead_lost_reasons',
  'app.leads',
  'app.lead_phones',
  'app.opportunities',
  'app.requirements',
  'app.proposals',
  'app.activities',
  'app.opportunity_stage_history',
  'app.tax_codes',
  'app.payment_terms',
  'app.quotations',
  'app.quotation_versions',
  'app.quotation_lines',
  'app.quotation_tax_summary',
  'app.quotation_version_editors',
  'app.quotation_acceptances',
  'app.quotation_evidence_confirmations',
  'app.quotation_status_history',
  'app.sales_units',
  'app.hs_codes',
  'app.sales_line_titles',
  'app.sales_line_defaults',
  'app.sales_line_suggestions',
  'app.sales_orders',
  'app.sales_order_lines',
  'app.sales_order_tax_summary',
  'app.sales_order_evidence',
  'app.sales_order_delivery_releases',
  'app.billing_schedule_lines',
  'app.invoices',
  'app.invoice_lines',
  'app.invoice_tax_summary',
  'app.invoice_print_log',
  'app.invoice_pending_prints',
  'app.payments',
  'app.payment_proofs',
  'app.payment_promises',
  'app.withholding_codes',
  'app.open_items',
  'app.open_item_allocations',
  'app.posting_events',
];

/** The live sell-side tables: 0981/0982 replaced the split contact tables with the unified party tables. */
const SELL_SIDE_LIVE_TABLES: readonly string[] = SELL_SIDE_TABLES.flatMap((table) => {
  if (table === 'app.customer_contacts') return ['app.party_contacts', 'app.party_contact_emails'];
  if (table === 'app.customer_contact_phones') return ['app.party_contact_phones'];
  return [table];
});

const SEED_LABEL_NORM = 'went quiet (rls test)';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let a: TenantWithEntity;
let b: TenantWithEntity;

/** Runs fn as bos_app in one transaction that sets the bos.* settings inFixtureTx sets, for `scope`. */
async function asTenant<T>(
  scope: { tenantId: string; organizationId: string },
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    const settings: Record<string, string> = {
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:rls-sell-side-test',
      'bos.correlation_id': `rls-sell-side-test:${randomUUID()}`,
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
  for (const t of [a, b]) {
    await asTenant(t, (c) =>
      c.query(
        "INSERT INTO app.lead_lost_reasons (tenant_id, label, label_norm, position) VALUES ($1, 'Went quiet (rls test)', 'went quiet (rls test)', 900)",
        [t.tenantId],
      ),
    );
  }
});

afterAll(async () => {
  await Promise.all([owner?.end(), app?.end()]);
  await testDb?.drop();
});

describe('sell-side tables under row-level security (0314)', () => {
  it.each(SELL_SIDE_LIVE_TABLES)(
    'S1 every sell-side table has the tenant policy and is not forced: %s',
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

  it("S2 with tenant A set, the app role sees only A's rows", async () => {
    const rows = await asTenant(
      a,
      async (c) =>
        (
          await c.query<{ tenant_id: string }>(
            'SELECT tenant_id FROM app.lead_lost_reasons WHERE label_norm = $1',
            [SEED_LABEL_NORM],
          )
        ).rows,
    );
    expect(rows).toEqual([{ tenant_id: a.tenantId }]);
  });

  it('S3 with no tenant set, the app role sees no sell-side row', async () => {
    for (const table of [
      'app.lead_lost_reasons',
      'app.tax_codes',
      'app.payment_terms',
      'app.withholding_codes',
    ]) {
      const { rows } = await app.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows, table).toEqual([{ n: 0 }]);
    }
  });

  it('S4 the app role cannot write a row of another tenant', async () => {
    await expect(
      asTenant(a, (c) =>
        c.query(
          "INSERT INTO app.lead_lost_reasons (tenant_id, label, label_norm, position) VALUES ($1, 'Intruder', 'intruder', 901)",
          [b.tenantId],
        ),
      ),
    ).rejects.toMatchObject({
      code: '42501',
      message: expect.stringContaining('row-level security') as unknown,
    });
  });

  it('S5 the owner still sees both tenants', async () => {
    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.lead_lost_reasons WHERE label_norm = $1',
      [SEED_LABEL_NORM],
    );
    expect(rows).toEqual([{ n: 2 }]);
  });

  it('S6 the migration names exactly the sell-side tables, in a form the probe detects', () => {
    let sql = '';
    try {
      sql = readFileSync(
        new URL('../migrations/0314_tenant_rls_sell_side.sql', import.meta.url),
        'utf8',
      );
    } catch {
      // A missing file leaves no name, which the assertion below reports.
    }
    const named = [...sql.matchAll(/app\.enable_tenant_rls\(\s*'([a-z_]+\.[a-z0-9_]+)'/g)].map(
      (m) => m[1],
    );
    expect(named).toEqual(SELL_SIDE_TABLES);
  });
});
