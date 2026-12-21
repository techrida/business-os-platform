// Shared set-up of the acknowledgement integration tests (unit S07), copied from portal-vendor.integration.test.ts:
// a real Postgres, an issued PO written with the real insertVersion, vendors with portal users, proof documents.
import { randomUUID } from 'node:crypto';

import type { Permission, Scope } from '@bos/contracts';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createPortalUser,
  createStaffUser,
  createDb,
  createTenantWithEntity,
  type DbHandle,
  purchaseOrderLines,
  purchaseOrders,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';
import { vi } from 'vitest';

import type { Principal } from '../../../../platform/authz/principal';
import type { UserDirectory } from '../../../../platform/authz/user-directory';
import type { CoreConfig } from '../../../../platform/config/config';
import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../../platform/db/tx';
import { NotifyService } from '../../../../platform/notify/notify.service';
import { quotationLineAmounts } from '../../sourcing/sourcing.rules';
import { insertVersion } from '../purchase-order.writes';

export interface Harness {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
  scopeA: TxScope;
  scopeB: TxScope;
  staffId: string;
  approverId: string;
  deptA: string;
  vatCode: string;
}

export const ISSUED_AT = new Date('2026-11-10T06:00:00Z');

/** drizzle-orm/node-postgres's `drizzle`, passed in by the test file: only test files may import the driver. */
export type Drizzle = (options: { client: never }) => Db;

export async function setUp(drizzle: Drizzle): Promise<Harness> {
  const testDb = await createTestDatabase();
  // The pool factory of @bos/db: only packages/db opens raw driver connections.
  const { pool: ownerPool } = createDb(testDb.ownerUrl, { max: 2 });
  const { pool: appPool } = createDb(testDb.appNoRlsUrl, { max: 8 });
  const db = drizzle({ client: appPool as never });
  const tenant = await createTenantWithEntity(appPool);
  const scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const otherEntityId = randomUUID();
  await exec(
    { db },
    scopeA,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${otherEntityId}, ${scopeA.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
  );
  const staffId = (
    await createStaffUser(appPool, {
      ...scopeA,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['procurement'],
    })
  ).userId;
  const approverId = (
    await createStaffUser(appPool, {
      ...scopeA,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['management'],
    })
  ).userId;
  const deptA = (await createDepartment(appPool, scopeA)).departmentId;
  const { rows } = await exec(
    { db },
    scopeA,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scopeA.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01') RETURNING id`,
  );
  return {
    testDb,
    appPool,
    ownerPool,
    db,
    scopeA,
    scopeB: { tenantId: scopeA.tenantId, organizationId: otherEntityId },
    staffId,
    approverId,
    deptA,
    vatCode: (rows[0] as { id: string }).id,
  };
}

export async function tearDown(h: Harness | undefined): Promise<void> {
  await h?.appPool.end();
  await h?.ownerPool.end();
  await h?.testDb.drop();
}

export function exec(h: Pick<Harness, 'db'>, scope: TxScope, q: ReturnType<typeof sql>) {
  return withTx(h.db, scope, systemActor('test'), (tx) => tx.execute(q));
}

export function notifyOf(h: Harness): NotifyService {
  return new NotifyService(
    h.db,
    {
      WORKSPACE_PUBLIC_URL: 'https://app.example.test',
      PORTAL_PUBLIC_URL: 'https://portal.example.test',
    } as CoreConfig,
    {} as UserDirectory,
    { add: vi.fn(() => Promise.resolve()) } as unknown as Queue,
  );
}

export const userActor = (userId: string): Actor => ({
  kind: 'user',
  id: userId,
  correlationId: 'po-ack-test',
});

/** A staff principal of tenant A acting in `scope`, holding `grants`. */
export function staffPrincipal(
  h: Harness,
  grants: [Permission, Scope][],
  scope: TxScope = h.scopeA,
): Principal {
  return {
    userId: h.staffId,
    zitadelUserId: 'z-staff',
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'idp-staff',
    roles: ['procurement'],
    departmentId: null,
    status: 'active',
    grants: new Map(grants),
  };
}

export interface TestVendor {
  partyId: string;
  idpOrgId: string;
}

let panSeq = 0;
/** An approved vendor with an active account in each of `accountIn`. */
export async function vendor(h: Harness, accountIn: TxScope[] = [h.scopeA]): Promise<TestVendor> {
  const { partyId, idpOrgId } = await createParty(h.appPool, {
    tenantId: h.scopeA.tenantId,
    kind: 'vendor',
    organizationId: h.scopeA.organizationId,
  });
  const name = `Vendor ${partyId.slice(0, 6)}`;
  const pan = String(400_000_000 + (panSeq += 1));
  await exec(
    h,
    h.scopeA,
    sql`UPDATE app.parties SET legal_name = ${name}, pan_vat_no = ${pan}
        WHERE tenant_id = ${h.scopeA.tenantId} AND id = ${partyId}`,
  );
  await exec(
    h,
    h.scopeA,
    sql`INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
        VALUES (${partyId}, ${h.scopeA.tenantId}, 'approved', ${h.staffId}, ${h.approverId})`,
  );
  for (const s of accountIn) {
    await exec(
      h,
      s,
      sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
          VALUES (${s.tenantId}, ${s.organizationId}, ${partyId}, true)`,
    );
  }
  return { partyId, idpOrgId };
}

/** An active portal user of `v`; returns its id and email. */
export async function portalUser(
  h: Harness,
  v: TestVendor,
): Promise<{ userId: string; email: string }> {
  const { userId } = await createPortalUser(h.appPool, {
    tenantId: h.scopeA.tenantId,
    idpOrgId: v.idpOrgId,
  });
  const { rows } = await h.ownerPool.query<{ email: string }>(
    'SELECT email FROM app.users WHERE id = $1',
    [userId],
  );
  return { userId, email: rows[0]!.email };
}

/** A vendor portal principal of `v` (user `userId`), acting in `scope`. */
export function vendorPrincipal(
  h: Harness,
  v: TestVendor,
  userId: string,
  scope: TxScope = h.scopeA,
): Principal {
  return {
    userId,
    zitadelUserId: `z-${v.partyId.slice(0, 8)}`,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    orgKind: 'vendor',
    partyId: v.partyId,
    idpOrgId: v.idpOrgId,
    roles: ['vendor_user'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>([
      ['portal.vendor.read', 'customer_org'],
      ['portal.vendor.submit', 'customer_org'],
    ]),
  };
}

let poSeq = 0;
/** An issued PO of `vendorId` in `scope` (version 1 by the real insertVersion, created by the staff user). */
export async function issuedPo(
  h: Harness,
  vendorId: string,
  scope: TxScope = h.scopeA,
): Promise<string> {
  const a = quotationLineAmounts('2', '50000.00', 1300);
  const prId = randomUUID();
  const dept =
    scope === h.scopeA ? h.deptA : (await createDepartment(h.appPool, scope)).departmentId;
  await exec(
    h,
    scope,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
        VALUES (${prId}, ${scope.tenantId}, ${scope.organizationId}, 'goods', ${dept}, ${h.staffId},
                ${(await createCostCenter(h.appPool, scope)).costCenterId}, 'Laptops', '2026-12-01', 'IT-2083', 'NPR')`,
  );
  await exec(
    h,
    scope,
    sql`UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = ${a.lineTotal},
          estimated_total_npr = ${a.lineTotal}, number = ${`PR-A-${prId.slice(0, 8)}`} WHERE id = ${prId}`,
  );
  const id = randomUUID();
  poSeq += 1;
  await exec(
    h,
    scope,
    sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
          purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
          approved_total_npr, approved_band, created_by)
        VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${`PO-A-${poSeq}`}, ${poSeq}, '2082/83',
                ${prId}, ${vendorId}, 'NPR', 30, ${a.lineTotal}, 1, ${a.lineTotal}, 'base', ${h.staffId})`,
  );
  await exec(
    h,
    scope,
    sql`INSERT INTO app.purchase_order_lines (id, tenant_id, organization_id, purchase_order_id,
          purchase_request_id, line_no, kind, description, uom, ordered_quantity, unit_price, tax_code_id, gross,
          tax_amount, line_total)
        VALUES (${randomUUID()}, ${scope.tenantId}, ${scope.organizationId}, ${id}, ${prId}, 1, 'goods', 'Laptop',
                'pcs', 2, '50000.00', ${h.vatCode}, ${a.gross}, ${a.taxAmount}, ${a.lineTotal})`,
  );
  await writeVersion(h, scope, id, 1, null);
  return id;
}

/** The next issued version of `poId`: currentVersion and a version row `version` with reason 'Change'. */
export async function newVersion(
  h: Harness,
  poId: string,
  version = 2,
  scope: TxScope = h.scopeA,
): Promise<void> {
  await writeVersion(h, scope, poId, version, 'Change');
}

async function writeVersion(
  h: Harness,
  scope: TxScope,
  id: string,
  version: number,
  reason: string | null,
): Promise<void> {
  await withTx(h.db, scope, systemActor('test'), async (tx) => {
    const [po] = await tx
      .update(purchaseOrders)
      .set({ status: 'issued', issuedAt: ISSUED_AT, issuedBy: h.staffId, currentVersion: version })
      .where(and(eq(purchaseOrders.tenantId, scope.tenantId), eq(purchaseOrders.id, id)))
      .returning();
    if (po === undefined) throw new Error('no PO');
    const lines = await tx
      .select()
      .from(purchaseOrderLines)
      .where(
        and(
          eq(purchaseOrderLines.tenantId, scope.tenantId),
          eq(purchaseOrderLines.purchaseOrderId, id),
        ),
      );
    await insertVersion(tx, scope, {
      po,
      lines,
      version,
      reason,
      total: po.approvedTotal,
      totalNpr: po.approvedTotalNpr,
      band: 'base',
      approvalRequestId: null,
      createdBy: h.staffId,
    });
  });
}

/** A document of `ownerType`/`ownerId` in `scope` with one version in `status`. Returns the document id. */
export async function documentFor(
  h: Harness,
  scope: TxScope,
  ownerType: string,
  ownerId: string,
  status: 'clean' | 'quarantined' | 'infected' = 'clean',
): Promise<string> {
  const documentId = randomUUID();
  const versionId = randomUUID();
  await exec(
    h,
    scope,
    sql`INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${scope.tenantId}, ${scope.organizationId}, ${ownerType}, ${ownerId})`,
  );
  await exec(
    h,
    scope,
    sql`INSERT INTO app.document_versions (id, tenant_id, organization_id, document_id, version, filename,
          declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at)
        VALUES (${versionId}, ${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1, 'proof.pdf',
                'application/pdf', 'application/pdf', 1024, decode(repeat('ab', 32), 'hex'),
                ${`${scope.tenantId}/${versionId}`}, ${status}, ${status === 'quarantined' ? null : ISSUED_AT})`,
  );
  return documentId;
}

/** The status and body of the HttpException `promise` rejects with. */
export async function errorOf(
  promise: Promise<unknown>,
): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException)
      return { status: error.getStatus(), body: error.getResponse() };
    throw error;
  }
  throw new Error('expected the call to fail');
}
