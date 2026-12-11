// Test harness for C04 reports, based on the real C03 fixtures.
// Integration tests of the reports hub (US-133, unit C03) on a real Postgres. Real: migrations, the reporting views,
// queries as bos_app, ReportsService with the registrations of ReportsModule. Faked: the request context (caller).
// Every test seeds its own legal entity, so one test's deals never reach another's totals. Tenant B has one deal of
// its own; a tenant-B caller of every report sees that deal and none of tenant A's rows (ruling R-83).
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/reports.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  type AccessScope,
  DEFAULT_ROLE_PERMISSIONS,
  type LeadSource,
  type OpportunityStage,
  type Permission,
  type ReportFilters,

} from '@bos/contracts';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  leads,
  opportunities,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { AuditService } from '../../platform/audit/audit.service';
import { ApprovalsAdminService } from '../approvals/admin.service';
import { ApprovalsService } from '../approvals/requests.service';
import { SqlUsersStore } from '../../platform/users/users.store';
import { SKIP_LIVE_PUBLISHER_CHECK } from '../../../test/support/second-person';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { ReportsModule } from './reports.module';
import { ReportsService } from './reports.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

type TenantScope = { tenantId: string; organizationId: string };
type Grants = Map<Permission, AccessScope>;

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let reports: ReportsService;
let scopeA: TenantScope;
let scopeB: TenantScope;
let ownerB = '';
let idpA = '';
let customerA = '';
const U = { s1: '', s2: '', boss: '' };

const roleGrants = (role: keyof typeof DEFAULT_ROLE_PERMISSIONS): Grants =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Grants;

const current: { scope: TenantScope; userId: string; grants: Grants } = {
  scope: { tenantId: '', organizationId: '' },
  userId: '',
  grants: new Map(),
};
const as = (userId: string, grants: Grants, scope: TenantScope) => {
  current.userId = userId;
  current.grants = grants;
  current.scope = scope;
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: {
      userId: current.userId,
      zitadelUserId: `z-${current.userId}`,
      ...current.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: idpA,
      roles: [],
      departmentId: null,
      status: 'active',
      grants: current.grants,
    } satisfies Principal,
  }),
};

/** A new legal entity of tenant A, so a test sees only the rows it seeds. */
async function freshEntity(): Promise<TenantScope> {
  const id = randomUUID();
  await withTx(
    db,
    scopeA,
    systemActor('test'),
    async (tx) =>
      await tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
            VALUES (${id}, ${scopeA.tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
      ),
  );
  return { tenantId: scopeA.tenantId, organizationId: id };
}

async function seedCustomer(inScope: TenantScope): Promise<string> {
  const { partyId } = await createParty(appPool, { tenantId: inScope.tenantId, kind: 'customer' });
  await withTx(
    db,
    inScope,
    systemActor('test'),
    async (tx) =>
      await tx.execute(
        sql`INSERT INTO app.customers
                (id, tenant_id, number, legal_name, name_norm, country, address_line, address_city)
            VALUES (${partyId}, ${inScope.tenantId}, ${`CUS-${partyId.slice(0, 8)}`}, 'Acme Pvt. Ltd.',
                    'acme pvt. ltd.', 'NP', '1 Durbar Marg', 'Kathmandu')`,
      ),
  );
  return partyId;
}

/** A deal seeded straight into the table; with `source`, it comes from a lead of that source. */
async function seedDeal(
  inScope: TenantScope,
  options: {
    stage?: OpportunityStage;
    owner?: string | null;
    value?: string;
    currency?: 'NPR' | 'USD';
    expectedClose?: string;
    source?: LeadSource;
    customerId?: string;
  } = {},
): Promise<string> {
  return withTx(db, inScope, systemActor('test'), async (tx) => {
    let leadId: string | null = null;
    if (options.source !== undefined) {
      const [lead] = await tx
        .insert(leads)
        .values({
          ...inScope,
          number: `LD-${randomUUID().slice(0, 8)}`,
          title: 'Acme website',
          source: options.source,
          companyName: 'Acme Pvt. Ltd.',
          contactName: 'Hari',
        })
        .returning({ id: leads.id });
      leadId = lead!.id;
    }
    const [row] = await tx
      .insert(opportunities)
      .values({
        ...inScope,
        number: `DEAL-${randomUUID().slice(0, 8)}`,
        name: 'Acme website',
        customerId: options.customerId ?? customerA,
        leadId,
        ownerUserId: options.owner === undefined ? U.s1 : options.owner,
        stage: options.stage ?? 'qualified',
        value: options.value ?? '100.00',
        currency: options.currency ?? 'NPR',
        expectedClose: options.expectedClose ?? null,
        ...(options.stage === 'lost' || options.stage === 'on_hold'
          ? { stageReason: 'seeded', stageNote: 'seeded note' }
          : {}),
      })
      .returning({ id: opportunities.id });
    return row!.id;
  });
}

/** A quotation with one current version, seeded straight into the tables, on a deal of its own. */
async function seedQuotation(
  inScope: TenantScope,
  options: { issueDate: string; total?: string; currency?: 'NPR' | 'USD'; owner?: string },
): Promise<string> {
  const opportunityId = await seedDeal(inScope, { owner: options.owner ?? U.s1 });
  const total = options.total ?? '100.00';
  return withTx(db, inScope, systemActor('test'), async (tx) => {
    const one = async (q: ReturnType<typeof sql>) =>
      (await tx.execute<{ id: string }>(q)).rows[0]!.id;
    const quotationId = await one(
      sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id, owner_user_id)
          VALUES (${inScope.tenantId}, ${inScope.organizationId}, ${`QT-${randomUUID().slice(0, 8)}`},
                  ${customerA}, ${opportunityId}, ${options.owner ?? U.s1}) RETURNING id`,
    );
    const versionId = await one(
      sql`INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
          VALUES (${inScope.tenantId}, ${inScope.organizationId}, ${quotationId}, 1, ${options.currency ?? 'NPR'},
                  ${options.issueDate}, ${options.issueDate}::date + 30)
          RETURNING id`,
    );
    await tx.execute(
      sql`UPDATE app.quotation_versions SET subtotal = ${total}, taxable_amount = ${total}, total = ${total}
           WHERE id = ${versionId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotations SET current_version_id = ${versionId} WHERE id = ${quotationId}`,
    );
    return quotationId;
  });
}

const run = (key: string, filters: ReportFilters = {}) => reports.get(key, filters);

/** The status, code and details of the HTTP error `fn` throws. */
async function failure(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: unknown; details?: unknown };
      return { status: error.getStatus(), code: body.code, details: body.details };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}



beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({connectionString:testDb.ownerUrl,max:1});
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpA = tenant.idpOrgId;
  U.s1 = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.s2 = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  U.boss = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
  customerA = await seedCustomer(scopeA);

  // Tenant B's own deal: no report of tenant A may count it, and it is all a tenant-B caller sees.
  const t2 = await createTenantWithEntity(appPool);
  scopeB = { tenantId: t2.tenantId, organizationId: t2.organizationId };
  ownerB = (await createStaffUser(appPool, { ...scopeB, idpOrgId: t2.idpOrgId })).userId;
  await seedDeal(scopeB, {
    owner: ownerB,
    value: '777.00',
    customerId: await seedCustomer(scopeB),
  });

  reports = new ReportsService(db, caller, new AuditService(db));
  new ReportsModule(reports).onModuleInit();
});

afterAll(async () => {
  await ownerPool?.end();
  await appPool?.end();
  await testDb?.drop();
});


export async function seedApproval(inScope: TenantScope, requester: string, hours: number, amountNpr = '50000.00') {
  as(U.boss, new Map(Object.keys(DEFAULT_ROLE_PERMISSIONS.founder).map(p => [p as Permission,'all' as const])), inScope);
  const audit = new AuditService(db);
  const notify = {notifyUser:vi.fn(async()=>undefined),notifyRole:vi.fn(async()=>undefined)};
  const writer = new ApprovalsService(db,audit,notify,new SqlUsersStore(db),caller,()=>new Date());
  const admin = new ApprovalsAdminService(db,audit,caller,()=>new Date());
  const existing = await withTx(db,inScope,systemActor('test'),async tx => await tx.execute(sql`SELECT id FROM app.workflow_definitions WHERE tenant_id=${inScope.tenantId} AND organization_id=${inScope.organizationId} AND key='c04_test'`));
  if(existing.rows.length===0){
    await admin.createWorkflow({key:'c04_test',name:'C04 test',spec:{documentType:'c04_test',steps:[{id:'approve',kind:'user',user:U.boss,reason:'Review'}],rules:[]}});
    as(U.s2, current.grants,inScope);
    await admin.publish('c04_test',1,SKIP_LIVE_PUBLISHER_CHECK);
  }
  writer.registerSubject({documentType:'c04_test',onDecided:async()=>undefined,link:(_tx,id)=>`/memos/${id}`});
  as(requester,current.grants,inScope);
  const submitted=await withTx(db,inScope,systemActor('test'),tx=>writer.submit(tx,{documentType:'c04_test',documentId:randomUUID(),documentNumber:`C04-${randomUUID().slice(0,8)}`,title:'Report test',snapshot:{title:'Report test'},facts:{amountNpr},requesterUserId:requester,sodUserIds:[requester]}));
  await withTx(db,inScope,systemActor('test'),async tx=>await tx.execute(sql`UPDATE app.approval_steps SET activated_at=now()-${hours}*interval '1 hour' WHERE request_id=${submitted.requestId} AND seq=1`));
  return submitted.requestId;
}
export async function expiringQuotation(inScope:TenantScope, days:number, status:'sent'|'approved'|'draft'='sent', currency:'NPR'|'USD'='NPR',owner=U.s1) {
  const id=await seedQuotation(inScope,{issueDate:'2026-01-01',currency,owner});
  await withTx(db,inScope,systemActor('test'),async tx=>await tx.execute(sql`UPDATE app.quotation_versions v SET status=${status},valid_until=(now() AT TIME ZONE 'Asia/Kathmandu')::date+${days}::int FROM app.quotations q WHERE q.id=${id} AND v.id=q.current_version_id`));
  return id;
}
export { reports, db, ownerPool, appPool, scopeA, scopeB, ownerB, U, as, roleGrants, freshEntity, seedDeal, run, failure, caller, current };
