import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createCostCenter,
  createDepartment,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { PartyContactsService } from '../../parties/party-contacts.service';
import { PartyReadinessService } from '../../parties/party-readiness.service';
import { VendorHistoryService } from './vendor-history.service';
import { VendorsService } from '../vendors.service';
import { VerificationService } from '../../verification/verification.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let tenantId: string;
let orgA: string;
let orgB: string;
let idpOrgId: string;
let deptA: string;
let deptB: string;
let costCenterA: string;
let costCenterB: string;
let users: Record<'founder' | 'procurement' | 'other', string>;
let vendorService: VendorsService;
let history: VendorHistoryService;

const current: {
  userId: string;
  organizationId: string;
  grants: Map<Permission, Scope>;
} = { userId: '', organizationId: '', grants: new Map() };

const grantsFor = (role: RoleKey): Map<Permission, Scope> =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

const as = (
  who: keyof typeof users,
  grants: Map<Permission, Scope> = grantsFor('founder'),
  organizationId = orgA,
) => {
  current.userId = users[who];
  current.grants = grants;
  current.organizationId = organizationId;
};

const scopeNow = () => ({ tenantId, organizationId: current.organizationId });
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeNow(),
  orgKind: 'staff',
  partyId: null,
  idpOrgId,
  roles: [],
  departmentId: null,
  status: 'active',
  grants: current.grants,
});
const caller = {
  current: () => ({
    scope: scopeNow(),
    actor: { kind: 'user' as const, id: current.userId, correlationId: 's11-vendor-history' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const decision = can(principalNow(), action, ref);
    if (!decision.allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
    }
  },
};

async function ownerTx<T>(
  scope: { tenantId: string; organizationId: string },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await ownerPool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of Object.entries({
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:s11-fixture',
      'bos.correlation_id': `s11:${randomUUID()}`,
      'bos.ip': '',
      'bos.user_agent': '',
    })) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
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

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  tenantId = tenant.tenantId;
  orgA = tenant.organizationId;
  idpOrgId = tenant.idpOrgId;
  orgB = randomUUID();
  await ownerTx({ tenantId, organizationId: orgA }, (client) =>
    client.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
       VALUES ($1, $2, $1, 'ENT-B', 'Entity B', 'Entity B', false)`,
      [orgB, tenantId],
    ),
  );
  users = {
    founder: (await createStaffUser(appPool, { tenantId, organizationId: orgA, idpOrgId })).userId,
    procurement: (await createStaffUser(appPool, { tenantId, organizationId: orgA, idpOrgId }))
      .userId,
    other: (await createStaffUser(appPool, { tenantId, organizationId: orgA, idpOrgId })).userId,
  };
  await ownerTx({ tenantId, organizationId: orgA }, (client) =>
    client.query(
      `INSERT INTO app.user_entities (tenant_id, organization_id, user_id, is_default)
       VALUES ($1, $2, $3, false)`,
      [tenantId, orgB, users.founder],
    ),
  );
  deptA = (await createDepartment(appPool, { tenantId, organizationId: orgA })).departmentId;
  deptB = (await createDepartment(appPool, { tenantId, organizationId: orgB })).departmentId;
  costCenterA = (await createCostCenter(appPool, { tenantId, organizationId: orgA })).costCenterId;
  costCenterB = (await createCostCenter(appPool, { tenantId, organizationId: orgB })).costCenterId;

  const audit = new AuditService(db);
  const verification = {
    resetForIdentityChangeInTx: vi.fn().mockResolvedValue({ reset: false }),
  } as unknown as VerificationService;
  vendorService = new VendorsService(
    db,
    authz as never,
    caller,
    verification,
    audit,
    new PartyContactsService(db, authz as never, caller),
    new PartyReadinessService(db, authz as never, caller),
    new NumberingService(),
  );
  history = new VendorHistoryService(db, caller, vendorService, audit);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => as('founder'));

async function newVendor(who: keyof typeof users = 'founder') {
  as(who);
  return vendorService.create(
    {
      legalName: `Vendor ${randomUUID()}`,
      kind: 'company',
      pan: String(Math.floor(100_000_000 + Math.random() * 899_999_999)),
      vatRegistered: true,
      country: 'NP',
    },
    randomUUID(),
  );
}

async function insertRequest(
  scope: { tenantId: string; organizationId: string },
  requester = users.founder,
) {
  const id = randomUUID();
  const departmentId = scope.organizationId === orgA ? deptA : deptB;
  const costCenterId = scope.organizationId === orgA ? costCenterA : costCenterB;
  await ownerTx(scope, (client) =>
    client.query(
      `INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
        requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
       VALUES ($1, $2, $3, 'goods', $4, $5, $6, 'History fixture', '2026-12-31', 'IT', 'NPR')`,
      [id, scope.tenantId, scope.organizationId, departmentId, requester, costCenterId],
    ),
  );
  return id;
}

let poSequence = 0;
let receiptSequence = 0;
async function insertOrder(
  vendorId: string,
  options: {
    scope?: { tenantId: string; organizationId: string };
    createdAt?: string;
    issuedAt?: string;
  } = {},
) {
  const scope = options.scope ?? { tenantId, organizationId: orgA };
  const requestId = await insertRequest(scope);
  const id = randomUUID();
  const sequence = ++poSequence;
  await ownerTx(scope, (client) =>
    client.query(
      `INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
        purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
        approved_total_npr, approved_band, created_by, issued_at, created_at)
       VALUES ($1, $2, $3, $4, $5, '2083/84', $6, $7, 'NPR', 30, '100.00', 1,
        '100.00', 'base', $8, $9, coalesce($10::timestamptz, now()))`,
      [
        id,
        scope.tenantId,
        scope.organizationId,
        `PO-S11-${sequence}`,
        sequence,
        requestId,
        vendorId,
        users.founder,
        options.issuedAt ?? null,
        options.createdAt ?? null,
      ],
    ),
  );
  return { id, requestId };
}

async function insertDocument(
  scope: { tenantId: string; organizationId: string },
  ownerId: string,
) {
  const id = randomUUID();
  await ownerTx(scope, (client) =>
    client.query(
      `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
       VALUES ($1, $2, $3, 'vendor_bill_intake', $4)`,
      [id, scope.tenantId, scope.organizationId, ownerId],
    ),
  );
  return id;
}

async function insertRfqAndQuotation(vendorId: string) {
  const scope = { tenantId, organizationId: orgA };
  const requestId = await insertRequest(scope);
  const rfqId = randomUUID();
  const quotationId = randomUUID();
  const documentId = await insertDocument(scope, vendorId);
  await ownerTx(scope, async (client) => {
    await client.query(
      `INSERT INTO app.rfqs (id, tenant_id, organization_id, purchase_request_id, number, deadline, created_by)
       VALUES ($1, $2, $3, $4, $5, '2026-12-31', $6)`,
      [rfqId, tenantId, orgA, requestId, `RFQ-S11-${rfqId.slice(0, 8)}`, users.founder],
    );
    await client.query(
      `INSERT INTO app.rfq_vendors (tenant_id, organization_id, rfq_id, vendor_id, invited_by, invited_at)
       VALUES ($1, $2, $3, $4, $5, '2026-12-10T12:00:00Z')`,
      [tenantId, orgA, rfqId, vendorId, users.founder],
    );
    await client.query(
      `INSERT INTO app.vendor_quotations (id, tenant_id, organization_id, rfq_id, purchase_request_id,
        vendor_id, vendor_ref, currency, subtotal, tax_amount, total, fx_rate, total_npr,
        document_id, recorded_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Q-123', 'NPR', '100.00', '13.00', '113.00', 1,
        '113.00', $7, $8, '2026-12-11T12:00:00Z')`,
      [quotationId, tenantId, orgA, rfqId, requestId, vendorId, documentId, users.founder],
    );
    await client.query('UPDATE app.rfqs SET recommended_quotation_id = $1 WHERE id = $2', [
      quotationId,
      rfqId,
    ]);
  });
  return { rfqId, quotationId };
}

async function insertReceipt(poId: string) {
  const id = randomUUID();
  const sequence = ++receiptSequence;
  await ownerTx({ tenantId, organizationId: orgA }, (client) =>
    client.query(
      `INSERT INTO app.receipts (id, tenant_id, organization_id, number, number_seq, fiscal_year,
        purchase_order_id, kind, received_at, created_by)
       VALUES ($1, $2, $3, $4, $5, '2083/84', $6, 'goods', '2026-12-12', $7)`,
      [id, tenantId, orgA, `GRN-S11-${id.slice(0, 8)}`, sequence, poId, users.founder],
    ),
  );
  return id;
}

async function insertBill(vendorId: string) {
  const id = randomUUID();
  const documentId = await insertDocument({ tenantId, organizationId: orgA }, vendorId);
  await ownerTx({ tenantId, organizationId: orgA }, (client) =>
    client.query(
      `INSERT INTO app.vendor_bills (id, tenant_id, organization_id, vendor_id, vendor_invoice_no,
        invoice_date, fiscal_year, currency, document_id, net_total, vat_total, payable_total,
        fx_rate, payable_total_npr, entered_by)
       VALUES ($1, $2, $3, $4, $5, '2026-12-13', '2083/84', 'NPR', $6,
        '100.00', '13.00', '113.00', 1, '113.00', $7)`,
      [id, tenantId, orgA, vendorId, `INV-${id}`, documentId, users.founder],
    ),
  );
  return id;
}

describe('VendorHistoryService.list', () => {
  it('lists every kind newest first and excludes another vendor', async () => {
    const vendor = await newVendor();
    const otherVendor = await newVendor();
    const { rfqId, quotationId } = await insertRfqAndQuotation(vendor.id);
    const order = await insertOrder(vendor.id, { createdAt: '2026-12-09T12:00:00Z' });
    const receiptId = await insertReceipt(order.id);
    const billId = await insertBill(vendor.id);
    await insertOrder(otherVendor.id);

    const rows = await history.list(vendor.id, { page: 1 });
    expect(rows.map((row) => row.kind)).toEqual([
      'bill',
      'receipt',
      'quotation',
      'rfq',
      'purchase_order',
    ]);
    expect(rows.map((row) => row.date)).toEqual([
      '2026-12-13',
      '2026-12-12',
      '2026-12-11',
      '2026-12-10',
      '2026-12-09',
    ]);
    expect(rows.find((row) => row.kind === 'rfq')?.id).toBe(rfqId);
    expect(rows.find((row) => row.kind === 'quotation')).toMatchObject({
      id: quotationId,
      number: 'Q-123',
      amountNpr: '113.00',
      status: 'recommended',
    });
    expect(rows.find((row) => row.kind === 'receipt')).toMatchObject({
      id: receiptId,
      amountNpr: null,
    });
    expect(rows.find((row) => row.kind === 'bill')?.id).toBe(billId);
    expect(rows.find((row) => row.kind === 'purchase_order')?.amountNpr).toBe('100.00');
  });

  it("includes only kinds the caller's grants permit", async () => {
    const vendor = await newVendor();
    await insertRfqAndQuotation(vendor.id);
    const order = await insertOrder(vendor.id);
    await insertReceipt(order.id);
    await insertBill(vendor.id);
    const vendorAndSourcing = new Map<Permission, Scope>([
      ['vendor.read', 'all'],
      ['procurement.sourcing', 'all'],
    ]);
    as('founder', vendorAndSourcing);
    expect((await history.list(vendor.id, { page: 1 })).map((row) => row.kind).sort()).toEqual([
      'quotation',
      'rfq',
    ]);
  });

  it('pages by 50', async () => {
    const vendor = await newVendor();
    for (let index = 0; index < 55; index += 1) await insertOrder(vendor.id);
    const first = await history.list(vendor.id, { page: 1 });
    const second = await history.list(vendor.id, { page: 2 });
    expect(first).toHaveLength(50);
    expect(second).toHaveLength(5);
  });

  it('returns 404 for a vendor outside own reach and 403 when vendor.read is absent', async () => {
    const vendor = await newVendor('procurement');
    const own = new Map<Permission, Scope>([['vendor.read', 'own']]);
    as('other', own);
    await expect(history.list(vendor.id, { page: 1 })).rejects.toBeInstanceOf(NotFoundException);
    as('founder', new Map());
    await expect(history.list(vendor.id, { page: 1 })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("omits another entity's order", async () => {
    const vendor = await newVendor();
    await ownerTx({ tenantId, organizationId: orgB }, (client) =>
      client.query(
        `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
         VALUES ($1, $2, $3, true)`,
        [tenantId, orgB, vendor.id],
      ),
    );
    const inside = await insertOrder(vendor.id);
    await insertOrder(vendor.id, { scope: { tenantId, organizationId: orgB } });
    const rows = await history.list(vendor.id, { page: 1 });
    expect(rows.map((row) => row.id)).toEqual([inside.id]);
  });
});

describe('VendorHistoryService.activity', () => {
  it('shows kind and country edits with the actor and no PAN', async () => {
    const vendor = await newVendor();
    const pan = '123456789';
    await ownerTx({ tenantId, organizationId: orgA }, (client) =>
      client.query('UPDATE app.parties SET pan_vat_no = $1 WHERE id = $2', [pan, vendor.id]),
    );
    as('founder');
    await vendorService.update(vendor.id, vendor.version, {
      kind: 'foreign',
      country: 'IN',
      pan: null,
    });
    const rows = await history.activity(vendor.id);
    expect(typeof rows[0]?.actorName).toBe('string');
    expect(rows[0]?.actorName).not.toBe('');
    expect(rows[0]).toMatchObject({
      label: 'Kind or country changed',
      detail: 'Kind: company to foreign; Country: NP to IN',
    });
    expect(JSON.stringify(rows)).not.toContain(pan);
  });

  it('returns only the five public activity fields', async () => {
    const vendor = await newVendor();
    await vendorService.update(vendor.id, vendor.version, { kind: 'proprietor' });
    const rows = await history.activity(vendor.id);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['actorName', 'detail', 'id', 'label', 'occurredAt']);
    }
  });
});
