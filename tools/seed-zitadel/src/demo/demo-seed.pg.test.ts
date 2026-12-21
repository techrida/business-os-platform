// The demo seed against a database of the shared test cluster (vitest-global-setup.ts, needs Docker), migrated to
// the latest migration. Each test gets a tenant of its own.
// Run with: pnpm --filter ./tools/seed-zitadel exec vitest run src/demo/demo-seed.pg.test.ts
import { randomUUID } from 'node:crypto';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { PEOPLE_PROPOSED_GRANTS } from '@bos/contracts';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createParty,
  createTenantWithEntity,
} from '../../../../packages/db/src/testing/fixtures.js';
import type { SeedScope } from '../db-seed.js';
import { DEMO_HR_APPROVAL_GRANTS, DEMO_PAYROLL_GRANTS } from './platform.js';
import { DEMO_VENDOR_PAN } from './personas.js';
import { demoSeedContext, runDemoSeed, type DemoStaffPerson } from './run.js';

const SETUP_TIMEOUT = 180_000;
const TEST_TIMEOUT = 60_000;

const OUTBOUND_KEYS = [
  'outbound.payment_reminders',
  'outbound.payment_notices',
  'outbound.customer_statement',
  'outbound.contract_signing',
  'outbound.vendor_emails',
  'outbound.vendor_payment_status',
];

let testDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  vi.stubEnv('BOS_DEMO_SEED', '1');
  testDb = await createTestDatabase();
  // The seed runs as the table owner, like the real tool.
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 3 });
}, SETUP_TIMEOUT);

afterAll(async () => {
  vi.unstubAllEnvs();
  await owner?.end();
  await testDb?.drop();
}, 60_000);

interface DemoTenant extends SeedScope {
  zitadelOrgId: string;
  people: DemoStaffPerson[];
}

/** A tenant with its staff IdP org and the VEND-NUTS party the tenancy step creates. */
async function demoTenant(): Promise<DemoTenant> {
  const tenant = await createTenantWithEntity(owner);
  await createParty(owner, { tenantId: tenant.tenantId, kind: 'vendor', code: 'VEND-NUTS' });
  const org = await owner.query<{ zitadel_org_id: string }>(
    'SELECT zitadel_org_id FROM app.idp_orgs WHERE id = $1',
    [tenant.idpOrgId],
  );
  // users.zitadel_user_id is unique across tenants, so each tenant has a prefix.
  const prefix = `pg-demo-${randomUUID().slice(0, 8)}`;
  const person = (key: string, role: string, displayName: string): DemoStaffPerson => ({
    personaKey: key,
    zitadelUserId: `${prefix}-${key}`,
    email: `${key}@dev.bos.test`,
    displayName,
    role,
  });
  return {
    tenantId: tenant.tenantId,
    organizationId: tenant.organizationId,
    correlationId: `pg-test-${randomUUID()}`,
    zitadelOrgId: org.rows[0]?.zitadel_org_id ?? '',
    people: [
      person('hrhead', 'hr', 'Holly Day'),
      person('hrstaff', 'hr', 'Rhea Cruiter'),
      person('procurement', 'procurement', 'Dev Procurement'),
      person('management', 'management', 'Dev Management'),
      // seedDemoPeople (H10) gives these three employee records. No founder: the real seed has no app.users row for
      // the founder at this point (the API creates it at first sign-in), so the demo seed must not need one.
      person('employee', 'operations_officer', 'Anita Break'),
      person('employee2', 'operations_officer', 'Tim Sheet'),
      person('linemanager', 'operations_officer', 'Manny Jer'),
    ],
  };
}

async function runDemo(tenant: DemoTenant): Promise<ReadonlyMap<string, string>> {
  const ctx = await demoSeedContext(owner, tenant.zitadelOrgId, 'c-1', tenant.people);
  await runDemoSeed(ctx);
  return ctx.users;
}

/** A write outside the seed, as some other actor (the audit triggers refuse a write without one). */
async function asFounder<T>(scope: SeedScope, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:pg-test', true),
              set_config('bos.correlation_id', $3, true), set_config('bos.ip', '', true),
              set_config('bos.user_agent', '', true)`,
      [scope.tenantId, scope.organizationId, `pg-test:${randomUUID()}`],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function settingRows(
  tenant: DemoTenant,
  key: string,
): Promise<{ version: number; value: unknown }[]> {
  const { rows } = await owner.query<{ version: number; value: unknown }>(
    `SELECT version, value FROM app.settings
     WHERE tenant_id = $1 AND organization_id = $2 AND key = $3 ORDER BY version`,
    [tenant.tenantId, tenant.organizationId, key],
  );
  return rows;
}

describe('demo seed on Postgres', () => {
  it(
    'gives the demo HR people the hr role',
    async () => {
      const tenant = await demoTenant();
      const users = await runDemo(tenant);

      expect([...users.keys()].sort()).toEqual([
        'employee',
        'employee2',
        'hrhead',
        'hrstaff',
        'linemanager',
        'management',
        'procurement',
      ]);
      const { rows } = await owner.query<{ role_keys: string[] }>(
        `SELECT ue.role_keys FROM app.user_entities ue
         WHERE ue.tenant_id = $1 AND ue.user_id = $2`,
        [tenant.tenantId, users.get('hrhead')],
      );
      expect(rows).toEqual([{ role_keys: ['hr'] }]);
    },
    TEST_TIMEOUT,
  );

  it(
    'links legacy demo employees to their personas before seeding manager lines',
    async () => {
      const tenant = await demoTenant();
      const ctx = await demoSeedContext(
        owner,
        tenant.zitadelOrgId,
        tenant.correlationId,
        tenant.people,
      );
      await asFounder(tenant, (client) =>
        client.query(
          `INSERT INTO app.employees
             (tenant_id, organization_id, employee_no, legal_name, status, employment_type, join_date, record_complete)
           VALUES
             ($1, $2, 'D-001', 'Anita Break', 'active', 'permanent', '2025-07-17', true),
             ($1, $2, 'D-002', 'Tim Sheet', 'active', 'permanent', '2025-07-17', true),
             ($1, $2, 'D-003', 'Manny Jer', 'active', 'permanent', '2025-07-17', true)`,
          [tenant.tenantId, tenant.organizationId],
        ),
      );

      await runDemoSeed(ctx);

      const { rows } = await owner.query<{
        employee_no: string;
        user_id: string | null;
        manager_user_id: string | null;
      }>(
        `SELECT report.employee_no, report.user_id, manager.user_id AS manager_user_id
         FROM app.employees report
         LEFT JOIN app.employee_manager_assignments line
           ON line.tenant_id = report.tenant_id AND line.organization_id = report.organization_id
             AND line.employee_id = report.id AND line.kind = 'functional'
         LEFT JOIN app.employees manager
           ON manager.tenant_id = line.tenant_id AND manager.organization_id = line.organization_id
             AND manager.id = line.manager_employee_id
         WHERE report.tenant_id = $1 AND report.organization_id = $2
           AND report.employee_no IN ('D-001', 'D-002')
         ORDER BY report.employee_no`,
        [tenant.tenantId, tenant.organizationId],
      );
      expect(rows).toEqual([
        {
          employee_no: 'D-001',
          user_id: ctx.users.get('employee'),
          manager_user_id: ctx.users.get('linemanager'),
        },
        {
          employee_no: 'D-002',
          user_id: ctx.users.get('employee2'),
          manager_user_id: ctx.users.get('linemanager'),
        },
      ]);
    },
    TEST_TIMEOUT,
  );

  it(
    'applies the proposed People grid and the payroll demo grants, not seeded, and bumps the authz version',
    async () => {
      const tenant = await demoTenant();
      await runDemo(tenant);

      const { rows } = await owner.query<{
        role_key: string;
        permission: string;
        scope: string;
        seeded: boolean;
      }>(
        'SELECT role_key, permission, scope, seeded FROM app.role_permissions WHERE tenant_id = $1',
        [tenant.tenantId],
      );
      const row = (role: string, permission: string) =>
        rows.find((r) => r.role_key === role && r.permission === permission);
      for (const grid of [PEOPLE_PROPOSED_GRANTS, DEMO_HR_APPROVAL_GRANTS, DEMO_PAYROLL_GRANTS]) {
        for (const [role, grants] of Object.entries(grid)) {
          for (const permission of Object.keys(grants)) {
            expect(row(role, permission), `${role} ${permission}`).toMatchObject({
              scope: 'all',
              seeded: false,
            });
          }
        }
      }
      const version = await owner.query<{ version: number }>(
        'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
        [tenant.tenantId],
      );
      expect(Number(version.rows[0]?.version)).toBeGreaterThanOrEqual(1);
    },
    TEST_TIMEOUT,
  );

  it(
    'turns the six outbound switches on in the demo company',
    async () => {
      const tenant = await demoTenant();
      await runDemo(tenant);

      for (const key of OUTBOUND_KEYS) {
        expect(await settingRows(tenant, key), key).toEqual([{ version: 1, value: true }]);
      }
    },
    TEST_TIMEOUT,
  );

  it(
    'a switch a tester turned off stays off after another run',
    async () => {
      const tenant = await demoTenant();
      await runDemo(tenant);
      await asFounder(tenant, (client) =>
        client.query(
          `INSERT INTO app.settings (tenant_id, organization_id, key, version, value, created_by)
           VALUES ($1, $2, 'outbound.vendor_emails', 2, 'false'::jsonb, NULL)`,
          [tenant.tenantId, tenant.organizationId],
        ),
      );

      await runDemo(tenant);

      expect(await settingRows(tenant, 'outbound.vendor_emails')).toEqual([
        { version: 1, value: true },
        { version: 2, value: false },
      ]);
    },
    TEST_TIMEOUT,
  );

  it(
    'a second run writes nothing',
    async () => {
      const tenant = await demoTenant();
      await runDemo(tenant);
      const counts = async () =>
        (
          await owner.query<Record<string, string>>(
            `SELECT
               (SELECT count(*) FROM app.users WHERE tenant_id = $1) AS users,
               (SELECT count(*) FROM app.user_entities WHERE tenant_id = $1) AS user_entities,
               (SELECT count(*) FROM app.role_permissions WHERE tenant_id = $1) AS role_permissions,
               (SELECT count(*) FROM app.settings WHERE tenant_id = $1) AS settings,
               (SELECT version FROM app.authz_versions WHERE tenant_id = $1) AS authz_version,
               (SELECT count(*) FROM app.vendors WHERE tenant_id = $1) AS vendors,
               (SELECT count(*) FROM audit.audit_events WHERE tenant_id = $1) AS audit_events`,
            [tenant.tenantId],
          )
        ).rows[0];
      const before = await counts();

      await runDemo(tenant);

      expect(await counts()).toEqual(before);
    },
    TEST_TIMEOUT,
  );

  it(
    'Nuts and Bolts Suppliers becomes an approved vendor',
    async () => {
      const tenant = await demoTenant();
      await runDemo(tenant);

      const { rows } = await owner.query<{ status: string; pan: string; approved: boolean }>(
        `SELECT v.status, p.pan_vat_no AS pan, v.approved_by IS NOT NULL AS approved
         FROM app.vendors v
         JOIN app.parties p ON p.tenant_id = v.tenant_id AND p.id = v.id
         WHERE v.tenant_id = $1 AND p.code = 'VEND-NUTS'`,
        [tenant.tenantId],
      );
      expect(rows).toEqual([{ status: 'approved', pan: DEMO_VENDOR_PAN, approved: true }]);
    },
    TEST_TIMEOUT,
  );
});
