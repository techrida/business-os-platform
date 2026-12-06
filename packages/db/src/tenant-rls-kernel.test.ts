// Migration 0312 (X-T06): row-level security on the 40 kernel tables. Isolation is proven as bos_app, the role
// the API runs as; the owner and bos_system appear only to show they still see every tenant.
// Run with: pnpm --filter @bos/db exec vitest run src/tenant-rls-kernel.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTwoTenants, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const KERNEL_TABLES: readonly (readonly [string, string])[] = [
  ['app.tenants', 'id'],
  ['app.organizations', 'tenant_id'],
  ['app.parties', 'tenant_id'],
  ['app.idp_orgs', 'tenant_id'],
  ['app.departments', 'tenant_id'],
  ['app.users', 'tenant_id'],
  ['app.user_roles', 'tenant_id'],
  ['app.role_permissions', 'tenant_id'],
  ['app.role_permission_levels', 'tenant_id'],
  ['app.authz_versions', 'tenant_id'],
  ['app.user_entities', 'tenant_id'],
  ['app.access_revisions', 'tenant_id'],
  ['app.access_assignment_rules', 'tenant_id'],
  ['app.access_assignment_handovers', 'tenant_id'],
  ['app.settings', 'tenant_id'],
  ['app.number_series', 'tenant_id'],
  ['app.fx_rates', 'tenant_id'],
  ['app.workflow_definitions', 'tenant_id'],
  ['app.workflow_versions', 'tenant_id'],
  ['app.approval_groups', 'tenant_id'],
  ['app.approval_group_members', 'tenant_id'],
  ['app.delegations', 'tenant_id'],
  ['app.approval_requests', 'tenant_id'],
  ['app.approval_steps', 'tenant_id'],
  ['app.approval_actions', 'tenant_id'],
  ['app.documents', 'tenant_id'],
  ['app.document_versions', 'tenant_id'],
  ['app.document_render_failures', 'tenant_id'],
  ['app.logo_image_stats', 'tenant_id'],
  ['app.idempotency_keys', 'tenant_id'],
  ['app.notifications', 'tenant_id'],
  ['app.outbox', 'tenant_id'],
  ['app.test_memos', 'tenant_id'],
  ['app.cost_centers', 'tenant_id'],
  ['app.party_import_batches', 'tenant_id'],
  ['app.company_bank_accounts', 'tenant_id'],
  ['app.expense_accounts', 'tenant_id'],
  ['app.verification_review_events', 'tenant_id'],
  ['audit.audit_events', 'tenant_id'],
  ['audit.chain_seals', 'tenant_id'],
];

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let system: Pool;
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
      'bos.actor_id': 'system:rls-kernel-test',
      'bos.correlation_id': `rls-kernel-test:${randomUUID()}`,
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

const ids = (rows: { id: string }[]): string[] => rows.map((r) => r.id);

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
  system = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  ({ a, b } = await createTwoTenants(owner));
});

afterAll(async () => {
  await Promise.all([owner?.end(), app?.end(), system?.end()]);
  await testDb?.drop();
});

describe('kernel tables under row-level security (0312)', () => {
  it('K1 every kernel table has the tenant policy and is not forced', async () => {
    for (const [table, column] of KERNEL_TABLES) {
      const { rows: rel } = await owner.query<{
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        'SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c WHERE c.oid = $1::regclass',
        [table],
      );
      expect(rel, table).toEqual([{ relrowsecurity: true, relforcerowsecurity: false }]);
      const { rows: policies } = await owner.query<{ polname: string; qual: string; chk: string }>(
        'SELECT polname, pg_get_expr(polqual, polrelid) AS qual, pg_get_expr(polwithcheck, polrelid) AS chk FROM pg_policy WHERE polrelid = $1::regclass',
        [table],
      );
      expect(
        policies.map((p) => p.polname),
        table,
      ).toEqual(['tenant_isolation']);
      const [policy] = policies;
      for (const expr of [policy?.qual, policy?.chk]) {
        expect(expr, table).toContain(column);
        expect(expr, table).toContain('current_tenant_id()');
      }
    }
  });

  it("K2 with tenant A set, the app role sees only A's tenant, entity and IdP org", async () => {
    const both = [a.tenantId, b.tenantId];
    const seen = await asTenant(a, async (c) => ({
      tenants: ids(
        (await c.query<{ id: string }>('SELECT id FROM app.tenants WHERE id = ANY($1)', [both]))
          .rows,
      ),
      organizations: ids(
        (
          await c.query<{ id: string }>(
            'SELECT id FROM app.organizations WHERE tenant_id = ANY($1)',
            [both],
          )
        ).rows,
      ),
      idpOrgs: ids(
        (
          await c.query<{ id: string }>('SELECT id FROM app.idp_orgs WHERE tenant_id = ANY($1)', [
            both,
          ])
        ).rows,
      ),
    }));
    expect(seen).toEqual({
      tenants: [a.tenantId],
      organizations: [a.organizationId],
      idpOrgs: [a.idpOrgId],
    });
  });

  it('K3 with no tenant set, the app role sees no kernel row', async () => {
    for (const table of ['app.tenants', 'app.organizations', 'app.idp_orgs', 'app.departments']) {
      const { rows } = await app.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows, table).toEqual([{ n: 0 }]);
    }
  });

  it('K4 the app role cannot write a row of another tenant', async () => {
    await expect(
      asTenant(a, (c) =>
        c.query(
          'INSERT INTO app.departments (id, tenant_id, organization_id, name) VALUES ($1, $2, $3, $4)',
          [randomUUID(), b.tenantId, b.organizationId, 'Intruder'],
        ),
      ),
    ).rejects.toMatchObject({
      code: '42501',
      message: expect.stringContaining('row-level security') as unknown,
    });
  });

  it('K5 the owner still sees both tenants', async () => {
    const { rows } = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.tenants WHERE id = ANY($1)',
      [[a.tenantId, b.tenantId]],
    );
    expect(rows).toEqual([{ n: 2 }]);
  });

  it('K6 the migration names exactly the kernel tables, in a form the probe detects', () => {
    let sql = '';
    try {
      sql = readFileSync(
        new URL('../migrations/0312_tenant_rls_kernel.sql', import.meta.url),
        'utf8',
      );
    } catch {
      // A missing file leaves no name, which the assertion below reports.
    }
    const named = [...sql.matchAll(/app\.enable_tenant_rls\(\s*'([a-z_]+\.[a-z0-9_]+)'/g)].map(
      (m) => m[1],
    );
    expect(named).toEqual(KERNEL_TABLES.map(([table]) => table));
  });

  it('K7 the system role still reads both tenants', async () => {
    const { rows } = await system.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.tenants WHERE id = ANY($1)',
      [[a.tenantId, b.tenantId]],
    );
    expect(rows).toEqual([{ n: 2 }]);
  });
});
