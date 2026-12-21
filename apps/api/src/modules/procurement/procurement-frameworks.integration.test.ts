// Search and comment reach for vendor, purchase request and purchase order records (S11 S1-S6).
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission, Scope } from '@bos/contracts';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  parties,
  partyRoles,
  purchaseOrders,
  purchaseRequests,
  vendorAccounts,
  vendors,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { VendorCommentSubject } from '../vendors/vendor.comment-subject';
import { PurchaseOrderCommentSubject } from './orders/purchase-order.comment-subject';
import { purchaseOrderSearchProvider } from './orders/purchase-order.search-provider';
import { PurchaseRequestCommentSubject } from './requests/purchase-request.comment-subject';
import { purchaseRequestSearchProvider } from './requests/purchase-request.search-provider';
import { SearchService } from '../search/search.service';
import { searchFragment, type SearchProvider } from '../search/search-provider';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

let testDb: TestDatabase;
let pool: Pool;
let db: Db;
let scope: TxScope;
let ownerId: string;
let colleagueId: string;
let vendorId: string;
let requestId: string;
let colleagueRequestId: string;
let orderId: string;
let search: SearchService;

const vendorSearchProvider: SearchProvider = {
  type: 'vendor',
  label: 'Vendors',
  permission: 'vendor.read',
  listPath: '/vendors',
  link: (id) => `/vendors/${id}`,
  fragment: (q, principal) => {
    const grant = principal.grants.get('vendor.read');
    const reach: SQL =
      principal.status !== 'active' || principal.orgKind !== 'staff' || grant === undefined
        ? sql`false`
        : grant === 'all'
          ? eq(parties.tenantId, principal.tenantId)
          : and(
              eq(parties.tenantId, principal.tenantId),
              eq(vendors.ownerUserId, principal.userId),
            )!;
    return searchFragment({
      type: 'vendor',
      q,
      from: sql`${parties}
        INNER JOIN ${vendors}
          ON ${vendors.tenantId} = ${parties.tenantId} AND ${vendors.id} = ${parties.id}
        INNER JOIN ${partyRoles}
          ON ${partyRoles.tenantId} = ${parties.tenantId}
          AND ${partyRoles.partyId} = ${parties.id} AND ${partyRoles.role} = 'vendor'`,
      id: sql`${parties.id}`,
      title: sql`${parties.legalName}`,
      subtitle: sql`${parties.panVatNo}`,
      status: sql`${vendors.status}`,
      columns: [parties.legalName, sql`NULL::text`, parties.panVatNo],
      reach,
    });
  },
};

const current: { userId: string; grants: ReadonlyMap<Permission, Scope> } = {
  userId: '',
  grants: new Map(),
};
const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 's11-frameworks' },
    principal: principalOf(current.userId, current.grants),
  }),
};
function principalOf(userId: string, grants: ReadonlyMap<Permission, Scope>): Principal {
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 's11-frameworks',
    roles: [],
    departmentId: null,
    status: 'active',
    grants,
  };
}

async function seedRequest(id: string, requesterUserId: string, number: string): Promise<void> {
  const department = await createDepartment(pool, scope);
  const costCenter = await createCostCenter(pool, scope);
  await withTx(db, scope, systemActor('s11-frameworks'), (tx) =>
    tx.insert(purchaseRequests).values({
      id,
      ...scope,
      number,
      requestType: 'goods',
      departmentId: department.departmentId,
      requesterUserId,
      costCenterId: costCenter.costCenterId,
      justification: `S11 framework request ${number}`,
      requiredBy: '2027-01-01',
      budgetCode: 'S11-TEST',
    }),
  );
}

async function subjectRead(subject: CommentSubject, p: Principal, id: string) {
  return withTx(
    db,
    scope,
    systemActor('s11-frameworks'),
    (tx) => subject.read(tx, p, id),
    READ_ONLY,
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 6 });
  db = drizzle({ client: pool });
  const tenant = await createTenantWithEntity(pool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  ownerId = (await createStaffUser(pool, { ...scope, idpOrgId: tenant.idpOrgId })).userId;
  colleagueId = (await createStaffUser(pool, { ...scope, idpOrgId: tenant.idpOrgId })).userId;

  vendorId = (await createParty(pool, { tenantId: scope.tenantId, kind: 'vendor' })).partyId;
  await withTx(db, scope, systemActor('s11-frameworks'), async (tx) => {
    await tx
      .update(parties)
      .set({ legalName: 'S11 Framework Search Vendor', panVatNo: '321654987', country: 'NP' })
      .where(eq(parties.id, vendorId));
    await tx.insert(vendors).values({
      id: vendorId,
      tenantId: scope.tenantId,
      createdBy: ownerId,
    });
  });
  await withTx(db, scope, systemActor('s11-frameworks'), (tx) =>
    tx.insert(vendorAccounts).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      vendorId,
      defaultCurrency: 'NPR',
    }),
  );
  search = new SearchService(db, caller);
  search.registerProvider(vendorSearchProvider);
  search.registerProvider(purchaseRequestSearchProvider);
  search.registerProvider(purchaseOrderSearchProvider);

  requestId = randomUUID();
  colleagueRequestId = randomUUID();
  await seedRequest(requestId, ownerId, 'PR-S11-OWN-2026');
  await seedRequest(colleagueRequestId, colleagueId, 'PR-S11-OTHER-2026');
  orderId = randomUUID();
  await withTx(db, scope, systemActor('s11-frameworks'), (tx) =>
    tx.insert(purchaseOrders).values({
      id: orderId,
      ...scope,
      number: 'PO-S11-2026',
      numberSeq: 911,
      fiscalYear: '2083/84',
      purchaseRequestId: requestId,
      vendorId,
      currency: 'NPR',
      paymentTermsDays: 30,
      approvedTotal: '1000.00',
      fxRate: '1',
      approvedTotalNpr: '1000.00',
      approvedBand: 'base',
      createdBy: ownerId,
    }),
  );
});

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

describe('S11 global search providers', () => {
  it('S1 finds vendors only with vendor.read', async () => {
    current.userId = ownerId;
    current.grants = new Map([['vendor.read', 'all']]);
    const found = await search.search({
      q: 'S11 Framework Search Vendor',
      types: 'vendor',
      limit: 10,
    });
    expect(found.groups[0]?.hits.map((hit) => hit.id)).toContain(vendorId);
    current.grants = new Map();
    expect(
      (await search.search({ q: 'S11 Framework Search Vendor', types: 'vendor', limit: 10 }))
        .groups,
    ).toEqual([]);
  });

  it('S2 finds only the requester’s own request with own reach', async () => {
    current.userId = ownerId;
    current.grants = new Map([['procurement.pr.read', 'own']]);
    const found = await search.search({ q: 'PR-S11-', types: 'purchase_request', limit: 10 });
    expect(found.groups[0]?.hits.map((hit) => hit.id)).toContain(requestId);
    expect(found.groups.flatMap((group) => group.hits.map((hit) => hit.id))).not.toContain(
      colleagueRequestId,
    );
  });

  it('S3 finds an order by vendor name with its order route', async () => {
    current.userId = ownerId;
    current.grants = new Map([
      ['procurement.po.issue', 'all'],
      ['procurement.pr.read', 'all'],
    ]);
    const found = await search.search({
      q: 'S11 Framework Search Vendor',
      types: 'purchase_order',
      limit: 10,
    });
    expect(found.groups[0]?.hits).toContainEqual(
      expect.objectContaining({
        id: orderId,
        href: `/procurement/orders/${orderId}`,
      }),
    );
  });
});

describe('S11 comment subject reach', () => {
  it('S4 allows a vendor reader and refuses a caller without vendor.read', async () => {
    const subject = new VendorCommentSubject();
    expect(
      await subjectRead(subject, principalOf(ownerId, new Map([['vendor.read', 'all']])), vendorId),
    ).toBe(true);
    expect(await subjectRead(subject, principalOf(ownerId, new Map()), vendorId)).toBe(false);
  });

  it('S5 limits request comments to the requester under own reach', async () => {
    const subject = new PurchaseRequestCommentSubject();
    const grants = new Map<Permission, Scope>([['procurement.pr.read', 'own']]);
    expect(await subjectRead(subject, principalOf(ownerId, grants), requestId)).toBe(true);
    expect(await subjectRead(subject, principalOf(ownerId, grants), colleagueRequestId)).toBe(
      false,
    );
  });

  it('S6 allows a bill reader who reaches the order and refuses a caller with no order grant', async () => {
    const subject = new PurchaseOrderCommentSubject();
    expect(
      await subjectRead(
        subject,
        principalOf(ownerId, new Map([['payables.bill.read', 'all']])),
        orderId,
      ),
    ).toBe(true);
    expect(await subjectRead(subject, principalOf(ownerId, new Map()), orderId)).toBe(false);
  });
});
