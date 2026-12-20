import { randomUUID } from 'node:crypto';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createParty,
  createTenantWithEntity,
  type TenantWithEntity,
} from '../../../../packages/db/src/testing/fixtures.js';
import { demoSeedHook } from './run.js';
import { seedSecondTenantRows, type TenantFounder } from './second-tenant.js';

const SETUP_TIMEOUT = 180_000;
const TEST_TIMEOUT = 60_000;

let testDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  vi.stubEnv('BOS_DEMO_SEED', '1');
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 3 });
}, SETUP_TIMEOUT);

afterAll(async () => {
  vi.unstubAllEnvs();
  await owner?.end();
  await testDb?.drop();
}, 60_000);

interface TwoTenants {
  t1: TenantWithEntity;
  t2: TenantWithEntity;
  t2Org: string;
}

async function twoTenants(): Promise<TwoTenants> {
  const t1 = await createTenantWithEntity(owner);
  const t2 = await createTenantWithEntity(owner);
  await createParty(owner, { tenantId: t1.tenantId, kind: 'customer', code: 'CUST-DEV' });
  const org = await owner.query<{ zitadel_org_id: string }>(
    'SELECT zitadel_org_id FROM app.idp_orgs WHERE id = $1',
    [t2.idpOrgId],
  );
  return { t1, t2, t2Org: org.rows[0]?.zitadel_org_id ?? '' };
}

describe('second tenant seed rows', () => {
  it(
    'writes the founder and the near-match customer into the second tenant only',
    async () => {
      const { t1, t2, t2Org } = await twoTenants();
      const zitadelUserId = `zit-founder2-${randomUUID().slice(0, 8)}`;
      const founder: TenantFounder = {
        zitadelOrgId: t2Org,
        zitadelUserId,
        email: 'founder2@dev.bos.test',
        displayName: 'Max Profit',
        role: 'founder',
      };

      await seedSecondTenantRows(owner, 'c-1', founder);

      const users = await owner.query<{ id: string }>(
        'SELECT id FROM app.users WHERE tenant_id = $1 AND zitadel_user_id = $2',
        [t2.tenantId, zitadelUserId],
      );
      expect(users.rowCount).toBe(1);
      const userId = users.rows[0]!.id;
      const memberships = await owner.query<{ role_keys: string[] }>(
        'SELECT role_keys FROM app.user_entities WHERE tenant_id = $1 AND user_id = $2',
        [t2.tenantId, userId],
      );
      expect(memberships.rows).toEqual([{ role_keys: ['founder'] }]);
      const customers = await owner.query<{
        legal_name: string;
        pan_vat_no: string | null;
        owner_user_id: string;
      }>(
        `SELECT p.legal_name, p.pan_vat_no, c.owner_user_id
         FROM app.customers c
         JOIN app.parties p ON p.tenant_id = c.tenant_id AND p.id = c.id
         WHERE c.tenant_id = $1 AND p.code = 'CUST-SIDE'`,
        [t2.tenantId],
      );
      expect(customers.rows).toEqual([
        { legal_name: 'Dev Customers Co', pan_vat_no: '765432109', owner_user_id: userId },
      ]);
      const stale = await owner.query(
        'SELECT 1 FROM app.users WHERE tenant_id = $1 AND zitadel_user_id = $2',
        [t1.tenantId, zitadelUserId],
      );
      expect(stale.rowCount).toBe(0);
      const foreignParty = await owner.query(
        'SELECT 1 FROM app.parties WHERE tenant_id = $1 AND code = $2',
        [t1.tenantId, 'CUST-SIDE'],
      );
      expect(foreignParty.rowCount).toBe(0);
    },
    TEST_TIMEOUT,
  );

  it(
    'a second run writes nothing',
    async () => {
      const { t2, t2Org } = await twoTenants();
      const founder: TenantFounder = {
        zitadelOrgId: t2Org,
        zitadelUserId: `zit-founder2-${randomUUID().slice(0, 8)}`,
        email: 'founder2@dev.bos.test',
        displayName: 'Max Profit',
        role: 'founder',
      };
      await seedSecondTenantRows(owner, 'c-1', founder);
      const counts = async () =>
        (
          await owner.query<Record<string, string>>(
            `SELECT
               (SELECT count(*) FROM app.users WHERE tenant_id = $1) AS users,
               (SELECT count(*) FROM app.user_entities WHERE tenant_id = $1) AS user_entities,
               (SELECT count(*) FROM app.parties WHERE tenant_id = $1) AS parties,
               (SELECT count(*) FROM app.customers WHERE tenant_id = $1) AS customers,
               (SELECT count(*) FROM app.party_accounts WHERE tenant_id = $1) AS party_accounts,
               (SELECT count(*) FROM audit.audit_events WHERE tenant_id = $1) AS audit_events`,
            [t2.tenantId],
          )
        ).rows[0];
      const before = await counts();
      expect(await seedSecondTenantRows(owner, 'c-2', founder)).toBe(0);
      expect(await counts()).toEqual(before);
    },
    TEST_TIMEOUT,
  );

  it(
    'the hook waits for the first tenant before provisioning',
    async () => {
      const hook = await demoSeedHook(testDb.ownerUrl);
      try {
        const passwords = new Map<string, string>();
        const ready = await hook.provisionTenants({
          api: {} as never,
          projectId: 'p',
          staffZitadelOrgId: 'zorg-missing',
          passwords,
          correlationId: 'c',
        });
        expect(ready).toBe(false);
        expect(hook.tenantsDeferred()).toBe(true);
        expect(passwords.size).toBe(0);
      } finally {
        await hook.close();
      }
    },
    TEST_TIMEOUT,
  );
});
