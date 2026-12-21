// Provisioning against a real Postgres database of the shared test cluster (vitest-global-setup.ts, needs Docker),
// migrated to the latest migration. The unit tests in provision-tenant.test.ts pin the step logic against fakes;
// these prove the Postgres store: tenant scope, kernel parity, the app-role isolation check and the once-only audit
// event.
// Run with: pnpm --filter @bos/seed-zitadel test src/provision-tenant.pg.test.ts
import { randomUUID } from 'node:crypto';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createTenantWithEntity,
  type TenantWithEntity,
} from '../../../packages/db/src/testing/fixtures.js';
import { setSeedActor } from './db-seed.js';
import { PgTenancyStore } from './index.js';
import {
  PgProvisionStore,
  ProvisionStepError,
  provisionTenant,
  type ProvisionDeps,
  type ProvisionInput,
} from './provision-tenant.js';
import { fakeApi, memoryState, type FakeApi, type MemoryState } from './provision-tenant.fakes.js';

const SETUP_TIMEOUT = 180_000;
const TEST_TIMEOUT = 60_000;

let testDb: TestDatabase;
let owner: Pool;
let store: PgProvisionStore;
let tenantA: TenantWithEntity;

async function kernelCounts(pool: Pool, tenantId: string) {
  const count = async (table: string): Promise<number> => {
    const result = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.${table} WHERE tenant_id = $1`,
      [tenantId],
    );
    return result.rows[0]?.n ?? 0;
  };
  return {
    rolePermissions: await count('role_permissions'),
    workflows: await count('workflow_definitions'),
    taxCodes: await count('tax_codes'),
  };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 3 });
  tenantA = await createTenantWithEntity(owner);
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await setSeedActor(client, {
      tenantId: tenantA.tenantId,
      organizationId: tenantA.organizationId,
      correlationId: 'setup-a',
    });
    await client.query(
      `UPDATE app.idp_orgs SET zitadel_org_id = 'zorg-a', name = 'A Staff' WHERE id = $1`,
      [tenantA.idpOrgId],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  store = PgProvisionStore.fromUrls(testDb.ownerUrl, testDb.appUrl);
  await PgTenancyStore.fromUrl(testDb.ownerUrl).seedKernel('zorg-a', 'corr-a');
}, SETUP_TIMEOUT);

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
}, 60_000);

describe('PgProvisionStore (provision-tenant.pg.test.ts)', () => {
  it(
    'upsertTenancy creates the given tenant beside an existing one',
    async () => {
      const tenantB = randomUUID();
      const changed = await store.upsertTenancy(
        {
          tenantId: tenantB,
          entity: { code: 'PB', name: 'Pg B', legalName: 'Pg B' },
          idpOrgs: [],
        },
        `pg-test-${randomUUID()}`,
      );

      expect(changed).toBeGreaterThan(0);
      const tenants = await owner.query<{ id: string }>('SELECT id FROM app.tenants ORDER BY id');
      expect(tenants.rows.map((row) => row.id)).toEqual(
        expect.arrayContaining([tenantA.tenantId, tenantB]),
      );
      const entity = await owner.query<{ code: string }>(
        'SELECT code FROM app.organizations WHERE tenant_id = $1 AND is_default',
        [tenantB],
      );
      expect(entity.rows[0]?.code).toBe('PB');
    },
    TEST_TIMEOUT,
  );

  it(
    'a second tenant without a tenant id is refused',
    async () => {
      const before = await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM app.tenants');
      await expect(
        store.upsertTenancy(
          { entity: { code: 'PC', name: 'Pg C', legalName: 'Pg C' }, idpOrgs: [] },
          `pg-test-${randomUUID()}`,
        ),
      ).rejects.toThrow('more than one tenant exists');
      const after = await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM app.tenants');
      expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    },
    TEST_TIMEOUT,
  );
});

describe('provisionTenant against Postgres', () => {
  let api: FakeApi;
  let deps: ProvisionDeps;
  let input: ProvisionInput;
  let state: MemoryState;
  let tenantB: string;
  let organizationB: string;
  let zitadelOrgB: string;

  beforeAll(async () => {
    api = fakeApi();
    state = memoryState();
    input = {
      name: 'Pg Two',
      adminEmail: 'owner@pg.test',
      adminGivenName: 'Owner',
      adminFamilyName: 'Admin',
    };
    deps = {
      api,
      store,
      state,
      projectId: 'p1',
      loginOrigin: 'https://auth.example.com',
      correlationId: `pg-test-${randomUUID()}`,
      log: () => {},
    };
    const result = await provisionTenant(deps, input);
    tenantB = result.tenantId;
    organizationB = result.organizationId;
    zitadelOrgB = result.zitadelOrgId;
  }, SETUP_TIMEOUT);

  afterAll(() => {
    expect(tenantB).toBeTruthy();
    expect(organizationB).toBeTruthy();
    expect(zitadelOrgB).toBeTruthy();
  });

  it(
    "the first tenant's kernel and the new tenant's kernel match",
    async () => {
      const defaultEntity = await owner.query<{ code: string }>(
        'SELECT code FROM app.organizations WHERE tenant_id = $1 AND is_default',
        [tenantB],
      );
      expect(defaultEntity.rows[0]?.code).toBe('PT');

      const rolePermissions = async (tenantId: string) =>
        (
          await owner.query<{ role_key: string; permission: string; scope: string }>(
            'SELECT role_key, permission, scope FROM app.role_permissions WHERE tenant_id = $1 ORDER BY role_key, permission, scope',
            [tenantId],
          )
        ).rows.map((row) => `${row.role_key}|${row.permission}|${row.scope}`);
      const workflows = async (tenantId: string) =>
        (
          await owner.query<{ key: string }>(
            'SELECT key FROM app.workflow_definitions WHERE tenant_id = $1 ORDER BY key',
            [tenantId],
          )
        ).rows.map((row) => row.key);
      const taxCodes = async (tenantId: string) =>
        (
          await owner.query<{ code: string }>(
            'SELECT code FROM app.tax_codes WHERE tenant_id = $1 ORDER BY code',
            [tenantId],
          )
        ).rows.map((row) => row.code);

      const permissionsB = await rolePermissions(tenantB);
      expect(permissionsB.length).toBeGreaterThan(0);
      expect(permissionsB).toEqual(await rolePermissions(tenantA.tenantId));
      expect(await workflows(tenantB)).toEqual(await workflows(tenantA.tenantId));
      const codesB = await taxCodes(tenantB);
      expect(codesB.length).toBeGreaterThan(0);
      expect(codesB).toEqual(await taxCodes(tenantA.tenantId));
    },
    TEST_TIMEOUT,
  );

  it(
    'the new tenant passes the isolation check and is audited once',
    async () => {
      expect(await store.smoke(tenantB)).toEqual([]);
      const events = await owner.query<{ action: string; actor_kind: string; actor_id: string }>(
        `SELECT action, actor_kind, actor_id FROM audit.audit_events WHERE tenant_id = $1 AND action = 'tenant.provisioned'`,
        [tenantB],
      );
      expect(events.rows).toHaveLength(1);
      expect(events.rows[0]).toMatchObject({
        action: 'tenant.provisioned',
        actor_kind: 'system',
        actor_id: 'system:provision-tenant',
      });
      const auditCount = async (): Promise<number> => {
        const result = await owner.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM audit.audit_events WHERE tenant_id = $1',
          [tenantB],
        );
        return result.rows[0]?.n ?? 0;
      };
      const before = await auditCount();
      const second = await provisionTenant(deps, input);
      expect(second.ran).toEqual([]);
      expect(await auditCount()).toBe(before);
    },
    TEST_TIMEOUT,
  );

  it(
    'the isolation check finds leaks when RLS is not in play',
    async () => {
      const leaking = PgProvisionStore.fromUrls(testDb.ownerUrl, testDb.ownerUrl);
      const problems = await leaking.smoke(tenantB);
      expect(problems.some((problem) => problem.includes('rows of another tenant'))).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    'a post-kernel step failure preserves kernel rows and succeeds on idempotent retry',
    async () => {
      const localState = memoryState();
      const localInput: ProvisionInput = {
        name: 'Pg Three',
        adminEmail: 'owner3@pg.test',
        adminGivenName: 'Owner',
        adminFamilyName: 'Admin',
      };
      const localDeps: ProvisionDeps = {
        api,
        store,
        state: localState,
        projectId: 'p1',
        loginOrigin: 'https://auth.example.com',
        correlationId: `pg-test-${randomUUID()}`,
        log: () => {},
        beforeStep: (step) => {
          if (step === 'number_series') throw new Error('forced');
        },
      };
      let error: unknown;
      try {
        await provisionTenant(localDeps, localInput);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ProvisionStepError);
      const tenantC = localState.current()?.tenantId;
      if (!tenantC) throw new Error('the failed run did not record a tenant id');
      const afterFailure = await kernelCounts(owner, tenantC);
      expect(afterFailure.rolePermissions).toBeGreaterThan(0);
      expect(afterFailure.workflows).toBeGreaterThan(0);
      expect(afterFailure.taxCodes).toBeGreaterThan(0);

      const { beforeStep: _beforeStep, ...retryDeps } = localDeps;
      const second = await provisionTenant(retryDeps, localInput);
      expect(second.tenantId).toBe(tenantC);
      const afterRetry = await kernelCounts(owner, tenantC);
      expect(afterRetry).toEqual(afterFailure);
      expect(afterRetry).toEqual(await kernelCounts(owner, tenantB));
    },
    TEST_TIMEOUT,
  );

  it(
    'a failure inside the kernel step rolls back the kernel transaction and leaves no half-seeded rows',
    async () => {
      const localState = memoryState();
      const localInput: ProvisionInput = {
        name: 'Pg Four',
        adminEmail: 'owner4@pg.test',
        adminGivenName: 'Owner',
        adminFamilyName: 'Admin',
      };
      const localDeps: ProvisionDeps = {
        api,
        store,
        state: localState,
        projectId: 'p1',
        loginOrigin: 'https://auth.example.com',
        correlationId: `pg-test-${randomUUID()}`,
        log: () => {},
      };
      await owner.query(`
        CREATE OR REPLACE FUNCTION app.test_fail_workflow_insert() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'forced mid-kernel failure';
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER test_fail_workflow_insert_trg
        BEFORE INSERT ON app.workflow_definitions
        FOR EACH ROW EXECUTE FUNCTION app.test_fail_workflow_insert();
      `);
      let error: unknown;
      try {
        await provisionTenant(localDeps, localInput);
      } catch (caught) {
        error = caught;
      } finally {
        await owner.query(`
          DROP TRIGGER IF EXISTS test_fail_workflow_insert_trg ON app.workflow_definitions;
          DROP FUNCTION IF EXISTS app.test_fail_workflow_insert();
        `);
      }
      expect(error).toBeInstanceOf(ProvisionStepError);
      expect((error as ProvisionStepError).step).toBe('roles');
      const tenantD = localState.current()?.tenantId;
      if (!tenantD) throw new Error('the failed run did not record a tenant id');
      const afterFailure = await kernelCounts(owner, tenantD);
      expect(afterFailure).toEqual({ rolePermissions: 0, workflows: 0, taxCodes: 0 });

      const second = await provisionTenant(localDeps, localInput);
      expect(second.tenantId).toBe(tenantD);
      expect(await kernelCounts(owner, tenantD)).toEqual(await kernelCounts(owner, tenantB));
    },
    TEST_TIMEOUT,
  );
});
