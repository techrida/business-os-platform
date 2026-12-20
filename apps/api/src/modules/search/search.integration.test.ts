// Integration tests of the global search (unit C06) on a real Postgres. Real: migrations, the eight providers, the
// one UNION statement, run as bos_app inside withTx (row-level security sees the tenant withTx sets). Faked: the
// request context (a SearchCaller stub).
// Run: pnpm --filter @bos/api exec vitest run src/modules/search/search.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type Scope,
  SearchResultSchema,
} from '@bos/contracts';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  leads,
  opportunities,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { CUSTOMER_SEARCH } from '../customers/customer.search-provider';
import { INVOICE_SEARCH } from '../invoices/invoice.search-provider';
import { LEAD_SEARCH } from '../leads/lead.search-provider';
import { OPPORTUNITY_SEARCH } from '../opportunities/opportunity.search-provider';
import { PAYMENT_SEARCH } from '../payments/payment.search-provider';
import { PROJECT_SEARCH } from '../projects/project.search-provider';
import { QUOTATION_SEARCH } from '../quotations/quotation.search-provider';
import { SALES_ORDER_SEARCH } from '../sales-orders/sales-order.search-provider';
import type { SearchCaller } from './search.caller';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

type TenantScope = { tenantId: string; organizationId: string };

let testDb: TestDatabase;
let appPool: Pool;
let seedDb: Db;
let service: SearchService;
let controller: SearchController;
const queries: string[] = [];
const scopes = {} as Record<'A' | 'T2', TenantScope>;
const idp = {} as Record<'A' | 'T2', string>;
const U = { s1: '', s2: '', boss: '', bossT2: '' };
const seeded = { customer: '', himalayan: '', lead: '', deal: '', s1Lead: '', s2Lead: '' };

const management = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.management)) as Map<
  Permission,
  Scope
>;
const acting: {
  where: 'A' | 'T2';
  userId: string;
  grants: Map<Permission, Scope>;
  orgKind: Principal['orgKind'];
} = {
  where: 'A',
  userId: '',
  grants: management,
  orgKind: 'staff',
};
const principalNow = (): Principal => ({
  userId: acting.userId,
  zitadelUserId: `z-${acting.userId}`,
  ...scopes[acting.where],
  orgKind: acting.orgKind,
  partyId: null,
  idpOrgId: idp[acting.where],
  roles: ['management'],
  departmentId: null,
  level: 'staff',
  status: 'active',
  grants: acting.grants,
});
const caller = {
  current: () => ({
    scope: scopes[acting.where],
    actor: { kind: 'user' as const, id: acting.userId, correlationId: 'test-search' },
    principal: principalNow(),
  }),
} as unknown as SearchCaller;

async function seedCustomer(inScope: TenantScope, name: string): Promise<string> {
  const { partyId } = await createParty(appPool, { tenantId: inScope.tenantId, kind: 'customer' });
  await withTx(seedDb, inScope, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.parties SET legal_name = ${name}, address_line = '1 Durbar Marg', address_city = 'Kathmandu'
          WHERE id = ${partyId} AND tenant_id = ${inScope.tenantId}`,
    );
    await tx.execute(
      sql`INSERT INTO app.customers (id, tenant_id) VALUES (${partyId}, ${inScope.tenantId})`,
    );
  });
  return partyId;
}

async function seedLead(inScope: TenantScope, title: string, owner: string): Promise<string> {
  const id = randomUUID();
  await withTx(seedDb, inScope, systemActor('test'), async (tx) => {
    await tx.insert(leads).values({
      id,
      ...inScope,
      number: `LD-${id.slice(0, 8)}`,
      title,
      source: 'referral',
      companyName: 'Roofing Pvt. Ltd.',
      contactName: 'Bikash Thapa',
      emailNorm: `${id.slice(0, 8)}@example.com`,
      ownerUserId: owner,
    });
  });
  return id;
}

async function seedDeal(inScope: TenantScope, name: string, customerId: string, owner: string) {
  return withTx(seedDb, inScope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(opportunities)
      .values({
        ...inScope,
        number: `DEAL-${randomUUID().slice(0, 8)}`,
        name,
        customerId,
        ownerUserId: owner,
      })
      .returning({ id: opportunities.id });
    return row!.id;
  });
}

/** What a thrown HttpException answers: its status and its body's code. */
async function refusal(run: () => Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await run();
  } catch (err) {
    expect(err).toBeInstanceOf(HttpException);
    const e = err as HttpException;
    return { status: e.getStatus(), code: (e.getResponse() as { code?: unknown }).code };
  }
  throw new Error('expected a refusal');
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  seedDb = drizzle({ client: appPool });
  const db = drizzle({ client: appPool, logger: { logQuery: (query) => queries.push(query) } });

  const t1 = await createTenantWithEntity(appPool);
  scopes.A = { tenantId: t1.tenantId, organizationId: t1.organizationId };
  idp.A = t1.idpOrgId;
  const t2 = await createTenantWithEntity(appPool);
  scopes.T2 = { tenantId: t2.tenantId, organizationId: t2.organizationId };
  idp.T2 = t2.idpOrgId;
  U.s1 = (await createStaffUser(appPool, { ...scopes.A, idpOrgId: idp.A })).userId;
  U.s2 = (await createStaffUser(appPool, { ...scopes.A, idpOrgId: idp.A })).userId;
  U.boss = (await createStaffUser(appPool, { ...scopes.A, idpOrgId: idp.A })).userId;
  U.bossT2 = (await createStaffUser(appPool, { ...scopes.T2, idpOrgId: idp.T2 })).userId;

  // Tenant A: one Acme record of three types, a typo target, and two Zenith leads of different owners.
  seeded.customer = await seedCustomer(scopes.A, 'Acme Traders');
  seeded.himalayan = await seedCustomer(scopes.A, 'Himalayan Traders');
  seeded.lead = await seedLead(scopes.A, 'Acme roof', U.boss);
  seeded.deal = await seedDeal(scopes.A, 'Acme supply', seeded.himalayan, U.boss);
  seeded.s1Lead = await seedLead(scopes.A, 'Zenith roof', U.s1);
  seeded.s2Lead = await seedLead(scopes.A, 'Zenith wall', U.s2);
  // Tenant T2: two Acme leads, for the per-type limit; tenant A never sees them.
  await seedLead(scopes.T2, 'Acme gutter', U.bossT2);
  await seedLead(scopes.T2, 'Acme chimney', U.bossT2);

  service = new SearchService(db, caller);
  for (const provider of [
    CUSTOMER_SEARCH,
    LEAD_SEARCH,
    OPPORTUNITY_SEARCH,
    QUOTATION_SEARCH,
    SALES_ORDER_SEARCH,
    INVOICE_SEARCH,
    PAYMENT_SEARCH,
    PROJECT_SEARCH,
  ]) {
    service.registerProvider(provider);
  }
  controller = new SearchController(service);
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  acting.where = 'A';
  acting.userId = U.boss;
  acting.grants = management;
  acting.orgKind = 'staff';
  queries.length = 0;
});

describe('search results', () => {
  it('finds Acme across customer, lead and opportunity, grouped', async () => {
    const result = await service.search({ q: 'acme', limit: 5 });
    expect(() => SearchResultSchema.parse(result)).not.toThrow();
    expect(result.groups.map((g) => [g.type, g.hits.map((h) => h.id)])).toEqual([
      ['customer', [seeded.customer]],
      ['lead', [seeded.lead]],
      ['opportunity', [seeded.deal]],
    ]);
    expect(result.groups[0]).toMatchObject({ label: 'Customers', listHref: '/customers?q=acme' });
    expect(result.groups[1]?.hits[0]).toMatchObject({
      title: 'Acme roof',
      href: `/leads/${seeded.lead}`,
    });

    acting.where = 'T2';
    acting.userId = U.bossT2;
    const limited = await service.search({ q: 'acme', limit: 1 });
    expect(limited.groups.map((g) => [g.type, g.hits.length])).toEqual([['lead', 1]]);
  });

  it('typos match from three characters', async () => {
    const rankOf = async (q: string) => {
      const { rows } = await withTx(
        seedDb,
        scopes.A,
        systemActor('test'),
        async (tx) =>
          await tx.execute<{ id: string; rank: number }>(
            sql`SELECT "id", "rank" FROM (${CUSTOMER_SEARCH.fragment(q, principalNow())}) AS s`,
          ),
      );
      return rows;
    };
    const typo = await service.search({ q: 'Himalyan Traders', limit: 5 });
    expect(typo.groups[0]?.hits.map((h) => h.id)).toContain(seeded.himalayan);
    const typoRank = (await rankOf('Himalyan Traders')).find((r) => r.id === seeded.himalayan);
    expect(Number(typoRank?.rank)).toBeLessThan(1);

    const exact = await service.search({ q: 'Himalayan', limit: 5 });
    expect(exact.groups[0]?.hits[0]?.id).toBe(seeded.himalayan);
    const exactRank = (await rankOf('Himalayan')).find((r) => r.id === seeded.himalayan);
    expect(Number(exactRank?.rank)).toBe(1);
  });
});

describe('one statement', () => {
  it('runs one SQL statement for all eight types inside a tenant transaction', async () => {
    await service.search({ q: 'acme', limit: 5 });
    const reads = queries.filter((q) => /\bFROM\b/i.test(q));
    expect(reads).toHaveLength(1);
    expect(reads[0]!.match(/UNION ALL/g)).toHaveLength(7);
    const settings = queries.findIndex((q) => q.includes("set_config('bos.tenant_id'"));
    expect(settings).toBeGreaterThanOrEqual(0);
    expect(settings).toBeLessThan(queries.indexOf(reads[0]!));
  });
});

describe('reach and permissions', () => {
  it('a type the caller cannot read never appears', async () => {
    acting.grants = new Map<Permission, Scope>([['crm.lead.read', 'all']]);
    const leadsOnly = await service.search({ q: 'acme', limit: 5 });
    expect(leadsOnly.groups.map((g) => g.type)).toEqual(['lead']);

    acting.grants = new Map();
    queries.length = 0;
    const none = await service.search({ q: 'acme', limit: 5 });
    expect(none).toEqual({ q: 'acme', groups: [] });
    expect(queries).toHaveLength(0);
  });

  it('a record out of reach never appears', async () => {
    acting.userId = U.s1;
    acting.grants = new Map<Permission, Scope>([['crm.lead.read', 'own']]);
    const result = await service.search({ q: 'zenith', limit: 5 });
    expect(result.groups.map((g) => [g.type, g.hits.map((h) => h.id)])).toEqual([
      ['lead', [seeded.s1Lead]],
    ]);
  });
  it('a customer name out of reach is neither shown nor searched', async () => {
    acting.grants = new Map<Permission, Scope>([
      ['crm.opportunity.read', 'all'],
      ['customer.read', 'own'],
    ]);
    const byName = await service.search({ q: 'acme supply', limit: 5 });
    const deal = byName.groups.find((g) => g.type === 'opportunity')?.hits[0];
    expect(deal?.id).toBe(seeded.deal);
    expect(deal?.subtitle).toBeNull();

    const byCustomer = await service.search({ q: 'Himalayan', limit: 5 });
    expect(byCustomer.groups.find((g) => g.type === 'opportunity')).toBeUndefined();
  });
});

describe('minimum length and staff only', () => {
  it('under two characters is refused', async () => {
    expect(await refusal(() => controller.search({ q: 'a' }))).toEqual({
      status: 400,
      code: 'search_too_short',
    });
    expect(await refusal(() => controller.search({ q: ' a ' }))).toEqual({
      status: 400,
      code: 'search_too_short',
    });
  });

  it('a portal user is refused', async () => {
    acting.orgKind = 'customer';
    expect(await refusal(() => service.search({ q: 'acme', limit: 5 }))).toEqual({
      status: 403,
      code: 'forbidden',
    });
  });
});
