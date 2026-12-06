// The lead duplicate lookup under row-level security (X-T07, 0314). The lookup opens its own transaction through
// connect(), which X-T03's tenant pool does not wrap, so it must set the tenant itself or the leads and customers
// policies hide every row. Queried as bos_app through tenantScopedPool, as the API does; seeded as the owner.
// Run: pnpm --filter @bos/api exec vitest run src/modules/leads/lead-duplicates.tenant.integration.test.ts
import { randomUUID } from 'node:crypto';

import { type AccessScope, DEFAULT_ROLE_PERMISSIONS, type Permission } from '@bos/contracts';
import { createTwoTenants, leads, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { tenantScopedPool, type Db } from '../../platform/db/db.module';
import { runWithTenantScope } from '../../platform/db/tenant-scope';
import { systemActor, withTx } from '../../platform/db/tx';
import { LeadDuplicatesService } from './lead-duplicates.service';
import type { LeadsCaller } from './leads.caller';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let owner: Pool;
let appPool: Pool;
let service: LeadDuplicatesService;
let a: TenantWithEntity;
let leadA = '';
let leadB = '';

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  const db: Db = drizzle({ client: tenantScopedPool(appPool) });
  const ownerDb: Db = drizzle({ client: owner });
  let b: TenantWithEntity;
  ({ a, b } = await createTwoTenants(owner));

  const seedLead = async (t: TenantWithEntity): Promise<string> => {
    const id = randomUUID();
    await withTx(
      ownerDb,
      { tenantId: t.tenantId, organizationId: t.organizationId },
      systemActor('test'),
      (tx) =>
        tx.insert(leads).values({
          id,
          tenantId: t.tenantId,
          organizationId: t.organizationId,
          number: 'LD-RLS-1',
          title: 'RLS probe',
          source: 'referral',
          companyName: 'Himalayan Traders',
          contactName: 'Bikash Thapa',
          emailNorm: 'buyer@himalayan.example',
          phonesSearch: '+9779801112233',
        }),
    );
    return id;
  };
  leadA = await seedLead(a);
  leadB = await seedLead(b);

  const founderId = randomUUID();
  const principal: Principal = {
    userId: founderId,
    zitadelUserId: `z-${founderId}`,
    tenantId: a.tenantId,
    organizationId: a.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: a.idpOrgId,
    roles: ['founder'],
    departmentId: null,
    level: 'staff',
    status: 'active',
    grants: new Map(
      Object.entries(DEFAULT_ROLE_PERMISSIONS.founder) as [Permission, AccessScope][],
    ),
  };
  const caller = {
    current: () => ({
      scope: { tenantId: a.tenantId, organizationId: a.organizationId },
      actor: { kind: 'user' as const, id: founderId, correlationId: 'test-corr' },
      principal,
    }),
  };
  service = new LeadDuplicatesService(db, caller as unknown as LeadsCaller);
});

afterAll(async () => {
  await Promise.all([owner?.end(), appPool?.end()]);
  await testDb?.drop();
});

describe('lead duplicate lookup under row-level security', () => {
  it("LD1 the duplicate lookup finds the tenant's records under row-level security, and never another tenant's", async () => {
    const matches = await runWithTenantScope(
      a.tenantId,
      async () => await service.find({ company: 'Himalayan Traders' }),
    );
    const ids = matches.map((m) => m.id);
    expect(ids).toContain(leadA);
    expect(ids).not.toContain(leadB);
  });
});
