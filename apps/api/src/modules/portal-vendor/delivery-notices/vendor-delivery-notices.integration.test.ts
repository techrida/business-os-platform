// Integration test of vendor delivery notices (P7 unit S08) on a real Postgres (Testcontainers, needs Docker).
// Real: migrations as bos_owner, queries as bos_app, VendorDeliveryNoticesService, DocumentsService (storage on a temp
// dir, the `vendor_portal_intake` policy), AuditService, NotifyService with the SQL users store (the warehouse bell),
// and ScanProcessor against the fake clamd. Faked: the vendor caller (a Principal per test) and the scan queue.
// Setup copied from portal-vendor-inbox.integration.test.ts.
// Run: pnpm --filter @bos/api exec vitest run src/modules/portal-vendor/delivery-notices/vendor-delivery-notices.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { forbiddenPortalKeys, type Permission, type Scope } from '@bos/contracts';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import type { RoleCache } from '../../../platform/authz/role-cache';
import { UserDirectory } from '../../../platform/authz/user-directory';
import type { CoreConfig } from '../../../platform/config/config';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { ClamdClient } from '../../../platform/documents/clamd.client';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { eicarBytes, startFakeClamd, type FakeClamd } from '../../../platform/documents/fake-clamd';
import { ScanProcessor } from '../../../platform/documents/scan.processor';
import { SignedLinks } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import { NotifyService } from '../../../platform/notify/notify.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { SqlUsersStore } from '../../../platform/users/users.store';
import type { VendorPortalCaller } from '../../portal/vendor-portal.caller';
import type { InboxCaller } from '../inbox/portal-vendor-inbox.service';
import { vendorIntakeOwnerPolicy } from '../inbox/vendor-intake.policy';
import { VendorDeliveryNoticesService } from './vendor-delivery-notices.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 's08-it-signed-link-secret-0123456789abcdef';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const DISPATCHED = '2026-11-30';

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
/** A second tenant, for the cross-tenant 404s (R-82). */
let otherScope: TxScope;
let otherStaffId: string;
let otherApproverId: string;
let idpOrgId: string;
let staffId: string;
let approverId: string;
let deptId: string;
let taxCodeId: string;
let warehouseIds: string[];
let storageRoot: string;
let fakeClamd: FakeClamd;
let processor: ScanProcessor;
let service: VendorDeliveryNoticesService;

const current: { p: Principal | null } = { p: null };
const caller: VendorPortalCaller = {
  current: () => {
    if (current.p === null) throw new Error('no principal');
    return current.p;
  },
};

const exec = (q: ReturnType<typeof sql>, s: TxScope = scope) =>
  withTx(db, s, systemActor('test'), (tx) => tx.execute(q));

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  idpOrgId = tenant.idpOrgId;
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  staffId = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['procurement'] }))
    .userId;
  approverId = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['management'] }))
    .userId;
  warehouseIds = [
    (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['warehouse'] })).userId,
    (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['warehouse'] })).userId,
  ];
  deptId = (await createDepartment(appPool, scope)).departmentId;
  const other = await createTenantWithEntity(appPool);
  otherScope = { tenantId: other.tenantId, organizationId: other.organizationId };
  otherStaffId = (
    await createStaffUser(appPool, {
      ...otherScope,
      idpOrgId: other.idpOrgId,
      roleKeys: ['management'],
    })
  ).userId;
  // vendors_approved_by_check: the approver is never the creator.
  otherApproverId = (
    await createStaffUser(appPool, {
      ...otherScope,
      idpOrgId: other.idpOrgId,
      roleKeys: ['management'],
    })
  ).userId;
  const [tax] = (
    await exec(
      sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
          VALUES (${scope.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2024-01-01') RETURNING id`,
    )
  ).rows as { id: string }[];
  taxCodeId = tax!.id;

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-s08-it-'));
  const storage = new DiskStorageAdapter(storageRoot);
  const documentsAudit = { record: vi.fn(() => Promise.resolve(undefined)) };
  const documents = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, { claim: () => Promise.resolve(true) }),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    new AuthzService(db, {} as RoleCache),
    documentsAudit,
  );
  // What VendorPortalInboxModule does when it starts.
  documents.registerOwner(vendorIntakeOwnerPolicy(db));
  // The bell path reads only the users store; the config and queue are never touched.
  // The real role lookup, so the warehouse bell goes to the users that hold the role.
  const store = new SqlUsersStore(db);
  class Directory extends UserDirectory {
    resolve(): never {
      throw new Error('not used');
    }
    userIdsWithRole(...a: Parameters<UserDirectory['userIdsWithRole']>) {
      return store.userIdsWithRole(...a);
    }
    emailOf(...a: Parameters<UserDirectory['emailOf']>) {
      return store.emailOf(...a);
    }
  }
  const notify = new NotifyService(db, {} as CoreConfig, new Directory(), {} as Queue);
  service = new VendorDeliveryNoticesService(db, documents, new AuditService(db), caller, notify);
  fakeClamd = await startFakeClamd();
  processor = new ScanProcessor(
    db,
    storage,
    new ClamdClient({ host: fakeClamd.host, port: fakeClamd.port, timeoutMs: 5_000 }),
    documentsAudit,
    { notifyUser: vi.fn(() => Promise.resolve(undefined)) },
  );
});

afterAll(async () => {
  await fakeClamd?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------- helpers

interface TestVendor {
  partyId: string;
  userId: string;
  legalName: string;
  scope: TxScope;
}

let panSeq = 0;
/** An approved vendor with an account in the entity of `s` and one active portal user. */
async function vendor(s: TxScope = scope): Promise<TestVendor> {
  const staff =
    s === scope
      ? { created: staffId, approved: approverId }
      : { created: otherStaffId, approved: otherApproverId };
  const party = await createParty(appPool, {
    tenantId: s.tenantId,
    kind: 'vendor',
    organizationId: s.organizationId,
  });
  const legalName = `Vendor ${party.partyId.slice(0, 6)}`;
  const pan = String(500_000_000 + (panSeq += 1));
  await exec(
    sql`UPDATE app.parties SET legal_name = ${legalName}, pan_vat_no = ${pan}
        WHERE tenant_id = ${s.tenantId} AND id = ${party.partyId}`,
    s,
  );
  await exec(
    sql`INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
        VALUES (${party.partyId}, ${s.tenantId}, 'approved', ${staff.created}, ${staff.approved})`,
    s,
  );
  await exec(
    sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
        VALUES (${s.tenantId}, ${s.organizationId}, ${party.partyId}, true)`,
    s,
  );
  const { userId } = await createPortalUser(appPool, {
    tenantId: s.tenantId,
    idpOrgId: party.idpOrgId,
  });
  return { partyId: party.partyId, userId, legalName, scope: s };
}

function vendorPrincipal(v: TestVendor): Principal {
  return {
    userId: v.userId,
    zitadelUserId: `z-${v.userId.slice(0, 8)}`,
    tenantId: v.scope.tenantId,
    organizationId: v.scope.organizationId,
    orgKind: 'vendor',
    partyId: v.partyId,
    idpOrgId: `idp-${v.partyId.slice(0, 8)}`,
    roles: ['vendor_user'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>([
      ['portal.vendor.read', 'customer_org'],
      ['portal.vendor.submit', 'customer_org'],
    ]),
  };
}

function staffPrincipal(permissions: Permission[]): Principal {
  return {
    userId: staffId,
    zitadelUserId: `z-${staffId.slice(0, 8)}`,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId,
    roles: ['procurement'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(permissions.map((k) => [k, 'all'])),
  };
}

/** Runs `fn` as the request of `p`, as the tenancy interceptor binds it, and passes its scope and actor. */
function asPrincipal<T>(p: Principal, fn: (who: InboxCaller) => Promise<T>): Promise<T> {
  current.p = p;
  return runWithRequestStore('it-correlation', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    const s = { tenantId: p.tenantId, organizationId: p.organizationId };
    return fn({ scope: s, actor: { kind: 'user', id: p.userId, correlationId: 'it-correlation' } });
  });
}

const as = <T>(v: TestVendor, fn: (who: InboxCaller) => Promise<T>) =>
  asPrincipal(vendorPrincipal(v), fn);

/** The status and body of the HttpException `promise` rejects with. */
async function errorOf(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException)
      return { status: error.getStatus(), body: error.getResponse() };
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** Declares, uploads and scans a delivery file as `v`. */
async function deliveryFile(v: TestVendor, bytes = PDF, filename = 'challan.pdf') {
  const created = await as(v, (who) =>
    service.createFile(who, { filename, declaredMime: 'application/pdf', sizeBytes: bytes.length }),
  );
  expect(created.uploadPath).toBe(
    `/v1/portal/vendor/delivery-notices/files/${created.documentId}/versions/${created.versionId}/content`,
  );
  await as(v, (who) =>
    service.receiveFile(
      who,
      created.documentId,
      created.versionId,
      Readable.from(bytes),
      bytes.length,
    ),
  );
  const verdict = await processor.scanVersion({ versionId: created.versionId, ...scope }, true);
  return { ...created, verdict };
}

let poSeq = 0;
/** A purchase order of `vendorId` in `status` with two goods lines; answers its id, number and line ids. */
async function purchaseOrder(
  vendorId: string,
  status: 'draft' | 'issued' | 'partially_received' | 'fully_received' = 'issued',
): Promise<{ id: string; number: string; lineIds: string[] }> {
  const prId = randomUUID();
  await exec(
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
        VALUES (${prId}, ${scope.tenantId}, ${scope.organizationId}, 'goods', ${deptId}, ${staffId},
                ${(await createCostCenter(appPool, scope)).costCenterId}, 'Switches', '2026-12-31', 'IT-2083', 'NPR')`,
  );
  await exec(
    sql`UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = '1130.00',
          estimated_total_npr = '1130.00', number = ${`PR-DN-${prId.slice(0, 8)}`} WHERE id = ${prId}`,
  );
  const id = randomUUID();
  poSeq += 1;
  const number = `PO-DN-${poSeq}`;
  await exec(
    sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
          purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
          approved_total_npr, approved_band, created_by)
        VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${number}, ${poSeq}, '2082/83',
                ${prId}, ${vendorId}, 'NPR', 30, '1130.00', 1, '1130.00', 'base', ${staffId})`,
  );
  const lineIds: string[] = [];
  for (const [lineNo, description, ordered, cancelled] of [
    [1, '24-port switch', '5', '1'],
    [2, 'Patch cable', '10', '0'],
  ] as const) {
    const lineId = randomUUID();
    const q = Number(ordered);
    await exec(
      sql`INSERT INTO app.purchase_order_lines (id, tenant_id, organization_id, purchase_order_id,
            purchase_request_id, line_no, kind, description, uom, ordered_quantity, cancelled_quantity, unit_price,
            tax_code_id, gross, tax_amount, line_total)
          VALUES (${lineId}, ${scope.tenantId}, ${scope.organizationId}, ${id}, ${prId}, ${lineNo}, 'goods',
                  ${description}, 'pcs', ${ordered}, ${cancelled}, 10.00, ${taxCodeId}, ${(q * 10).toFixed(2)},
                  ${(q * 1.3).toFixed(2)}, ${(q * 11.3).toFixed(2)})`,
    );
    lineIds.push(lineId);
  }
  if (status !== 'draft') {
    await exec(
      sql`UPDATE app.purchase_orders SET status = ${status}, issued_at = now(), issued_by = ${staffId},
            current_version = 1 WHERE id = ${id}`,
    );
  }
  return { id, number, lineIds };
}

let receiptSeq = 0;
/** A draft receipt of the PO, as the receiving screen starts one. */
async function receipt(poId: string): Promise<string> {
  const id = randomUUID();
  receiptSeq += 1;
  await exec(
    sql`INSERT INTO app.receipts (id, tenant_id, organization_id, number, number_seq, fiscal_year, purchase_order_id,
          kind, received_at, status, created_by)
        VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${`GRN-DN-${receiptSeq}`}, ${receiptSeq},
                '2082/83', ${poId}, 'goods', '2026-12-01', 'draft', ${staffId})`,
  );
  return id;
}

const noticeBody = (poId: string, documentIds: string[], extra: Record<string, unknown> = {}) => ({
  purchaseOrderId: poId,
  vendorReference: 'CH-1',
  dispatchedOn: DISPATCHED,
  documentIds,
  ...extra,
});

/** Rows of a table for one notice, read as the owner (no tenant rule). */
async function countWhere(table: string, column: string, id: string): Promise<number> {
  const res = await ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.${table} WHERE ${column} = $1`,
    [id],
  );
  return res.rows[0]?.n ?? 0;
}

async function auditCount(entityId: string, action: string): Promise<number> {
  const res = await ownerPool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return res.rows[0]?.n ?? 0;
}

// ------------------------------------------------------------------------------------------------ tests

describe('vendor delivery notices', () => {
  it('a vendor sends a notice with files and lines, once per key, and the warehouse is told', async () => {
    const v = await vendor();
    const po = await purchaseOrder(v.partyId);
    const challan = await deliveryFile(v);
    const photo = await deliveryFile(v, PDF, 'photo.pdf');
    expect([challan.verdict, photo.verdict]).toEqual(['clean', 'clean']);
    const body = noticeBody(po.id, [challan.documentId, photo.documentId], {
      expectedOn: '2026-12-08',
      lines: [{ poLineId: po.lineIds[0], quantity: '2' }],
    });

    const first = await as(v, (who) => service.submit(who, body, 'dn-key-1'));
    const again = await as(v, (who) => service.submit(who, body, 'dn-key-1'));
    expect(again.id).toBe(first.id);
    expect(first).toMatchObject({
      purchaseOrderId: po.id,
      purchaseOrderNumber: po.number,
      vendorReference: 'CH-1',
      dispatchedOn: DISPATCHED,
      expectedOn: '2026-12-08',
      status: 'submitted',
      lines: [
        { poLineId: po.lineIds[0], lineNo: 1, description: '24-port switch', quantity: '2.0000' },
      ],
    });
    expect(first.documents.map((d) => d.filename).sort()).toEqual(['challan.pdf', 'photo.pdf']);
    expect('receiptId' in first).toBe(false);

    expect(await countWhere('vendor_delivery_notices', 'purchase_order_id', po.id)).toBe(1);
    expect(
      await countWhere('vendor_delivery_notice_documents', 'vendor_delivery_notice_id', first.id),
    ).toBe(2);
    expect(
      await countWhere('vendor_delivery_notice_lines', 'vendor_delivery_notice_id', first.id),
    ).toBe(1);
    expect(await auditCount(first.id, 'procurement.delivery_notice.submitted')).toBe(1);

    const bell = await ownerPool.query<{
      user_id: string;
      title: string;
      body: string;
      link: string;
    }>(
      'SELECT user_id, title, body, link FROM app.notifications WHERE dedupe_key = $1 ORDER BY user_id',
      [`delivery_notice:${first.id}:submitted`],
    );
    expect(bell.rows.map((r) => r.user_id)).toEqual([...warehouseIds].sort());
    expect(bell.rows[0]).toMatchObject({
      title: `Delivery on the way for purchase order ${po.number}`,
      body: `${v.legalName} sent a delivery notice, challan CH-1.`,
      link: `/procurement/orders/${po.id}`,
    });
  });

  it("another vendor's PO, file or notice answers 404", async () => {
    const a = await vendor();
    const b = await vendor();
    const poA = await purchaseOrder(a.partyId);
    const poOther = await purchaseOrder(a.partyId);
    const fileA = await deliveryFile(a);
    const fileB = await deliveryFile(b);

    const foreignPo = await errorOf(
      as(b, (who) => service.submit(who, noticeBody(poA.id, [fileB.documentId]), 'dn-404-1')),
    );
    expect(foreignPo.status).toBe(404);
    expect((await errorOf(as(b, (who) => service.orderLines(who, poA.id)))).status).toBe(404);

    const foreignFile = await errorOf(
      as(a, (who) => service.submit(who, noticeBody(poA.id, [fileB.documentId]), 'dn-404-2')),
    );
    expect(foreignFile.status).toBe(404);

    const foreignLine = await errorOf(
      as(a, (who) =>
        service.submit(
          who,
          noticeBody(poA.id, [fileA.documentId], {
            lines: [{ poLineId: poOther.lineIds[0], quantity: '1' }],
          }),
          'dn-404-3',
        ),
      ),
    );
    expect(foreignLine.status).toBe(404);

    const notice = await as(a, (who) =>
      service.submit(who, noticeBody(poA.id, [fileA.documentId]), 'dn-404-4'),
    );
    const foreignNotice = await errorOf(
      as(b, (who) => service.withdraw(who, notice.id, 'dn-404-5')),
    );
    expect(foreignNotice.status).toBe(404);
    expect(
      (await errorOf(as(a, (who) => service.withdraw(who, 'not-a-uuid', 'dn-404-6')))).status,
    ).toBe(404);
    expect(foreignPo.body).toEqual(foreignNotice.body);
  });

  it("another tenant's vendor gets 404 on the file, order-lines and withdraw routes (R-82)", async () => {
    const a = await vendor();
    const stranger = await vendor(otherScope);
    const po = await purchaseOrder(a.partyId);
    const f = await deliveryFile(a);
    const notice = await as(a, (who) =>
      service.submit(who, noticeBody(po.id, [f.documentId]), 'dn-xt-1'),
    );

    const results = [
      await errorOf(
        as(stranger, (who) =>
          service.receiveFile(who, f.documentId, f.versionId, Readable.from(PDF), PDF.length),
        ),
      ),
      await errorOf(as(stranger, (who) => service.orderLines(who, po.id))),
      await errorOf(as(stranger, (who) => service.withdraw(who, notice.id, 'dn-xt-2'))),
    ];
    expect(results.map((r) => r.status)).toEqual([404, 404, 404]);
    const res = await ownerPool.query<{ status: string }>(
      'SELECT status FROM app.vendor_delivery_notices WHERE id = $1',
      [notice.id],
    );
    expect(res.rows).toEqual([{ status: 'submitted' }]);
  });

  it('an infected file is refused with 409', async () => {
    const v = await vendor();
    const po = await purchaseOrder(v.partyId);
    const f = await deliveryFile(v, Buffer.concat([PDF, eicarBytes()]));
    expect(f.verdict).toBe('infected');

    const res = await errorOf(
      as(v, (who) => service.submit(who, noticeBody(po.id, [f.documentId]), 'dn-infected')),
    );
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'document_infected' });
    expect(await countWhere('vendor_delivery_notices', 'purchase_order_id', po.id)).toBe(0);
  });

  it('a closed or fully received PO is not open for deliveries', async () => {
    const v = await vendor();
    const po = await purchaseOrder(v.partyId, 'fully_received');
    const f = await deliveryFile(v);

    const res = await errorOf(
      as(v, (who) => service.submit(who, noticeBody(po.id, [f.documentId]), 'dn-closed')),
    );
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'invalid_transition',
      message: 'This purchase order is not open for deliveries',
    });
    const lines = await errorOf(as(v, (who) => service.orderLines(who, po.id)));
    expect(lines.status).toBe(409);

    const open = await purchaseOrder(v.partyId, 'partially_received');
    await expect(as(v, (who) => service.orderLines(who, open.id))).resolves.toEqual({
      purchaseOrderId: open.id,
      purchaseOrderNumber: open.number,
      lines: [
        {
          poLineId: open.lineIds[0],
          lineNo: 1,
          description: '24-port switch',
          orderedQuantity: '4.0000',
        },
        {
          poLineId: open.lineIds[1],
          lineNo: 2,
          description: 'Patch cable',
          orderedQuantity: '10.0000',
        },
      ],
    });
  });

  it('withdraw works until a receipt is started from the notice', async () => {
    const v = await vendor();
    const po = await purchaseOrder(v.partyId);
    const first = await as(v, async (who) =>
      service.submit(who, noticeBody(po.id, [(await deliveryFile(v)).documentId]), 'dn-w-1'),
    );
    const withdrawn = await as(v, (who) => service.withdraw(who, first.id, 'dn-w-2'));
    expect(withdrawn.status).toBe('withdrawn');
    expect(await auditCount(first.id, 'procurement.delivery_notice.withdrawn')).toBe(1);

    const second = await as(v, async (who) =>
      service.submit(who, noticeBody(po.id, [(await deliveryFile(v)).documentId]), 'dn-w-3'),
    );
    const receiptId = await receipt(po.id);
    const mark = () =>
      withTx(db, scope, systemActor('s08-receipt-test'), (tx) =>
        service.markReceived(tx, scope, second.id, receiptId),
      );
    await mark();
    const refused = await errorOf(as(v, (who) => service.withdraw(who, second.id, 'dn-w-4')));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'invalid_transition' });

    await expect(mark()).resolves.toBeUndefined();
    expect(await auditCount(second.id, 'procurement.delivery_notice.received')).toBe(1);
    const res = await ownerPool.query<{ status: string; receipt_id: string }>(
      'SELECT status, receipt_id FROM app.vendor_delivery_notices WHERE id = $1',
      [second.id],
    );
    expect(res.rows).toEqual([{ status: 'received', receipt_id: receiptId }]);

    const again = await errorOf(
      withTx(db, scope, systemActor('s08-receipt-test'), (tx) =>
        service.markReceived(tx, scope, first.id, receiptId),
      ),
    );
    expect(again.status).toBe(409);
  });

  it('the vendor list shows its own notices without the receipt id', async () => {
    const a = await vendor();
    const b = await vendor();
    const poA = await purchaseOrder(a.partyId);
    const poB = await purchaseOrder(b.partyId);
    await as(a, async (who) =>
      service.submit(
        who,
        noticeBody(poA.id, [(await deliveryFile(a)).documentId], { note: 'Fragile' }),
        'dn-l-1',
      ),
    );
    await as(b, async (who) =>
      service.submit(who, noticeBody(poB.id, [(await deliveryFile(b)).documentId]), 'dn-l-2'),
    );

    const { rows, total } = await as(a, (who) => service.listForVendor(who, {}));
    expect(total).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.purchaseOrderId).toBe(poA.id);
    expect(rows[0]).not.toHaveProperty('receiptId');
    expect(rows[0]).not.toHaveProperty('note');
    expect(forbiddenPortalKeys(rows[0])).toEqual([]);

    const stored = await ownerPool.query<{ note: string }>(
      'SELECT note FROM app.vendor_delivery_notices WHERE purchase_order_id = $1',
      [poA.id],
    );
    expect(stored.rows).toEqual([{ note: 'Fragile' }]);
    expect(
      (await errorOf(as(a, (who) => service.listForVendor(who, { status: 'lost' })))).status,
    ).toBe(400);
  });

  it('staff read the notices of a PO with the right permission only', async () => {
    const v = await vendor();
    const po = await purchaseOrder(v.partyId);
    const notice = await as(v, async (who) =>
      service.submit(who, noticeBody(po.id, [(await deliveryFile(v)).documentId]), 'dn-s-1'),
    );

    const views = await asPrincipal(staffPrincipal(['procurement.receipt.confirm']), () =>
      service.listForPurchaseOrder(po.id),
    );
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ id: notice.id, receiptId: null });
    expect(views[0]?.documents[0]?.filename).toBe('challan.pdf');

    const viaIssue = await asPrincipal(staffPrincipal(['procurement.po.issue']), () =>
      service.listForPurchaseOrder(po.id),
    );
    expect(viaIssue).toHaveLength(1);

    const forbidden = await errorOf(
      asPrincipal(staffPrincipal(['procurement.pr.read']), () =>
        service.listForPurchaseOrder(po.id),
      ),
    );
    expect(forbidden.status).toBe(403);
    const unknown = await errorOf(
      asPrincipal(staffPrincipal(['procurement.receipt.confirm']), () =>
        service.listForPurchaseOrder(randomUUID()),
      ),
    );
    expect(unknown.status).toBe(404);
  });
});
