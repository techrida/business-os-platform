import { randomUUID } from 'node:crypto';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTenantWithEntity } from '../../../../packages/db/src/testing/fixtures.js';
import type { DemoSeedContext } from './context.js';
import { DEMO_API_CLIENT } from './personas.js';
import { seedDemoApiClient } from './platform.js';
import { demoSeedContext, type DemoStaffPerson } from './run.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let owner: Pool;

beforeEach(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 3 });
});

afterEach(async () => {
  await owner?.end();
  await testDb?.drop();
});

async function demoCtx(): Promise<DemoSeedContext> {
  const tenant = await createTenantWithEntity(owner);
  const org = await owner.query<{ zitadel_org_id: string }>(
    'SELECT zitadel_org_id FROM app.idp_orgs WHERE id = $1',
    [tenant.idpOrgId],
  );
  const prefix = `pg-demo-${randomUUID().slice(0, 8)}`;
  const people: DemoStaffPerson[] = [
    {
      personaKey: 'founder',
      zitadelUserId: `${prefix}-founder`,
      email: 'founder@dev.bos.test',
      displayName: 'Dev Founder',
      role: 'founder',
    },
  ];
  return demoSeedContext(
    owner,
    org.rows[0]?.zitadel_org_id ?? '',
    `pg-test-${randomUUID()}`,
    people,
  );
}

describe('demo API client seed rows', () => {
  it('writes a hidden machine user and an active client holding crm.lead.write', async () => {
    const ctx = await demoCtx();
    const machine = `zit-machine-demo-${randomUUID().slice(0, 8)}`;

    await seedDemoApiClient(ctx, machine);

    const users = await owner.query<{ hidden_reason: string | null; email: string | null }>(
      'SELECT hidden_reason, email FROM app.users WHERE tenant_id = $1 AND zitadel_user_id = $2',
      [ctx.tenantId, machine],
    );
    expect(users.rows).toEqual([{ hidden_reason: 'service_account', email: null }]);
    const clients = await owner.query<{
      status: string;
      permission_keys: string[];
      name: string;
      created_by: string;
    }>(
      'SELECT status, permission_keys, name, created_by FROM app.api_clients WHERE tenant_id = $1 AND id = $2',
      [ctx.tenantId, DEMO_API_CLIENT.id],
    );
    expect(clients.rows).toEqual([
      {
        status: 'active',
        permission_keys: ['crm.lead.write'],
        name: 'Website lead form',
        created_by: ctx.users.get('founder'),
      },
    ]);
  });

  it('a second run writes nothing and does not bump the authz version', async () => {
    const ctx = await demoCtx();
    const machine = `zit-machine-demo-${randomUUID().slice(0, 8)}`;
    const first = await seedDemoApiClient(ctx, machine);
    expect(first).toBeGreaterThan(0);
    const versionOf = async () =>
      (
        await owner.query<{ version: number }>(
          'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
          [ctx.tenantId],
        )
      ).rows;
    const before = await versionOf();
    const second = await seedDemoApiClient(ctx, machine);
    expect(second).toBe(0);
    expect(await versionOf()).toEqual(before);
  });
});
