// S09 real payment-status integration: F11 payout commands and PayoutReadService feed the vendor portal view.
// Run: pnpm --filter @bos/api exec vitest run src/modules/portal-vendor/portal-vendor-payments.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RecordPayoutBody,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createCompanyBankAccount,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import type { UserDirectory } from '../../platform/authz/user-directory';
import type { CoreConfig } from '../../platform/config/config';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { ApprovalsService } from '../approvals/requests.service';
import { LedgerService } from '../ledger/ledger.service';
import { VendorBillsService } from '../payables/bills/vendor-bills.service';
import { PayoutReadService } from '../payouts/payout-read.service';
import { PayoutsService } from '../payouts/payouts.service';
import { VendorPayeeHandler } from '../payouts/vendor-payee.handler';
import type { VendorPortalCaller } from '../portal/vendor-portal.caller';
import { VendorPortalService } from './portal-vendor.service';
import { DrizzleVendorPortalStore } from './portal-vendor.store';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const PAID_ON = '2026-11-20';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId: string;
let bankId: string;
let expenseId: string;
let exemptTaxId: string;
const users: Record<'accountant' | 'finance' | 'finance2' | 'procurement' | 'management', string> = {
  accountant: '',
  finance: '',
  finance2: '',
  procurement: '',
  management: '',
};
const roleMembers = new Map<string, Partial<Record<RoleKey, string[]>>>();
const ledger = new LedgerService();
const portalCurrent: { principal: Principal | null } = { principal: null };
const portalCaller: VendorPortalCaller = {
  current: () => {
    if (portalCurrent.principal === null) throw new Error('no vendor principal');
    return portalCurrent.principal;
  },
};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

function staffCaller(userId: string, role: RoleKey) {
  const principal: Principal = {
    userId,
    zitadelUserId: `z-${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: grantsOf(role),
  };
  const caller = {
    current: () => ({
      scope,
      actor: { kind: 'user' as const, id: userId, correlationId: 's09-test' },
      principal,
    }),
  };
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      const decision = can(principal, action, ref);
      if (!decision.allowed) {
        throw new Error(`test role ${role} lacks ${action}: ${decision.reason}`);
      }
    },
  };
  return { caller, authz };
}

const directory = {
  userIdsWithRole: (w: TxScope, role: RoleKey) =>
    Promise.resolve(roleMembers.get(w.tenantId)?.[role] ?? []),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

function payoutsAs(userId: string, role: RoleKey): PayoutsService {
  const { caller, authz } = staffCaller(userId, role);
  const audit = new AuditService(db);
  const notify = new NotifyService(db, {} as CoreConfig, directory as unknown as UserDirectory, {
    add: () => Promise.resolve(),
  } as never);
  const service = new PayoutsService(
    db,
    audit,
    authz as unknown as AuthzService,
    caller,
    {} as never,
    new EventsService(),
    ledger,
    new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
    notify,
    new NumberingService(),
    new PayoutReadService(db),
  );
  service.registerPayeeHandler(new VendorPayeeHandler(ledger));
  return service;
}

function billsAs(userId: string): VendorBillsService {
  const { caller } = staffCaller(userId, 'accountant');
  const audit = new AuditService(db);
  const notify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const approvals = new ApprovalsService(db, audit, notify, directory, caller, () => now);
  return new VendorBillsService(
    db,
    approvals,
    audit,
    new SettingsService(db),
    caller,
    () => now,
    ledger,
  );
}

const exec = (q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('s09-test'), (tx) => tx.execute(q));

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 10 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  bankId = (
    await createCompanyBankAccount(appPool, { ...scope, name: 'Operating', last4: 'OPA1' })
  ).id;
  expenseId = (await createExpenseAccount(appPool, scope)).id;
  const tax = await exec(sql`
    INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
    VALUES (${scope.tenantId}, 'S09EXEMPT', 'S09 exempt', 'exempt', 0, false, '2020-01-01')
    RETURNING id
  `);
  exemptTaxId = (tax.rows[0] as { id: string }).id;

  for (const role of Object.keys(users) as (keyof typeof users)[]) {
    users[role] = (
      await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: [role] })
    ).userId;
  }
  roleMembers.set(scope.tenantId, {
    accountant: [users.accountant],
    finance: [users.finance],
    founder: [],
  });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

let panSeq = 0;
async function vendor(): Promise<{ id: string; bankId: string }> {
  const { partyId } = await createParty(appPool, {
    tenantId: scope.tenantId,
    kind: 'vendor',
    organizationId: scope.organizationId,
  });
  await exec(sql`
    INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
    VALUES (${partyId}, ${scope.tenantId}, ${`S09 vendor ${partyId.slice(0, 6)}`},
      ${String(600_000_000 + (++panSeq))}, 'approved', ${users.procurement}, ${users.management})
  `);
  await exec(sql`
    INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${partyId}, true)
  `);
  const vendorBankId = randomUUID();
  await exec(sql`
    INSERT INTO app.vendor_bank_accounts (id, tenant_id, vendor_id, bank_name, account_name,
      account_number_enc, account_fingerprint, last4, status, proposed_by, proposed_via)
    VALUES (${vendorBankId}, ${scope.tenantId}, ${partyId}, 'Nabil Bank', 'S09 vendor',
      decode('00', 'hex'), ${`fp-${randomUUID()}`}, '4321', 'proposed', ${users.procurement}, 'staff')
  `);
  return { id: partyId, bankId: vendorBankId };
}

interface Bill {
  id: string;
  openItemId: string;
}

async function approvedBill(vendorId: string, amount = '1000.00'): Promise<Bill> {
  const document = await exec(sql`
    INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
    VALUES (${scope.tenantId}, ${scope.organizationId}, 'vendor_bill_intake', ${vendorId})
    RETURNING id
  `);
  const created = await billsAs(users.accountant).create(
    {
      vendorPartyId: vendorId,
      kind: 'bill',
      vendorInvoiceNo: `S09-${randomUUID().slice(0, 8)}`,
      invoiceDate: '2026-11-09',
      currency: 'NPR',
      documentId: (document.rows[0] as { id: string }).id,
      lines: [{ accountId: expenseId, quantity: '1', unitPrice: amount, taxCodeId: exemptTaxId }],
    },
    randomUUID(),
  );
  await exec(sql`
    UPDATE app.vendor_bills SET status = 'approved', number = ${`BILL-S09-${created.id.slice(0, 8)}`}
    WHERE id = ${created.id}
  `);
  const opened = await withTx(db, scope, systemActor('s09-test'), (tx) =>
    ledger.openItem(tx, scope, systemActor('s09-test'), {
      side: 'payable',
      direction: 'credit',
      partyId: vendorId,
      sourceType: 'vendor_bill',
      sourceId: created.id,
      currency: 'NPR',
      amount,
      amountNpr: amount,
      fxRate: '1',
      accountingDate: '2026-11-09',
      documentDate: '2026-11-09',
    }),
  );
  return { id: created.id, openItemId: opened.item.id };
}

interface PaymentRequest {
  id: string;
  lineId: string;
}

async function requestFor(vendorId: string, vendorBankId: string, openItemId: string): Promise<PaymentRequest> {
  const requestId = randomUUID();
  await exec(sql`
    INSERT INTO app.payment_requests (id, tenant_id, organization_id, vendor_id, payment_type, currency,
      total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by)
    VALUES (${requestId}, ${scope.tenantId}, ${scope.organizationId}, ${vendorId}, 'settlement', 'NPR',
      1000.00, ${bankId}, ${vendorBankId}, '4321', 'approved', ${users.finance2})
  `);
  const line = await exec(sql`
    INSERT INTO app.payment_request_lines (tenant_id, organization_id, payment_request_id, line_no,
      open_item_id, amount)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${requestId}, 1, ${openItemId}, 1000.00)
    RETURNING id
  `);
  return { id: requestId, lineId: (line.rows[0] as { id: string }).id };
}

async function proof(requestId: string): Promise<string> {
  const created = await exec(sql`
    INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
    VALUES (${scope.tenantId}, ${scope.organizationId}, 'payout', ${requestId}) RETURNING id
  `);
  const documentId = (created.rows[0] as { id: string }).id;
  await exec(sql`
    INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
      declared_mime, size_bytes, storage_key, status)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1, 's09-proof.pdf',
      'application/pdf', 1024, ${`${scope.tenantId}/${randomUUID()}`}, 'clean')
  `);
  return documentId;
}

function recordBody(request: PaymentRequest, amount: string, bankReference: string): RecordPayoutBody {
  return {
    paymentRequestId: request.id,
    method: 'bank_transfer',
    paidOn: PAID_ON,
    bankReference,
    lines: [{ sourceKind: 'payment_request_line', paymentRequestLineId: request.lineId, amount }],
    proofDocumentIds: [],
  };
}

function setPortalVendor(vendorId: string): void {
  portalCurrent.principal = {
    userId: randomUUID(),
    zitadelUserId: `z-${vendorId.slice(0, 8)}`,
    ...scope,
    orgKind: 'vendor',
    partyId: vendorId,
    idpOrgId: 's09-test',
    roles: ['vendor_user'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>([['portal.vendor.read', 'customer_org']]),
  };
}

function vendorPortal(): VendorPortalService {
  // Testcontainers uses a bare Drizzle pool; the request-scoped tenant pool used by the API is not active here.
  const settings = { get: () => Promise.resolve(true) } as unknown as SettingsService;
  return new VendorPortalService(
    portalCaller,
    new DrizzleVendorPortalStore(db),
    {} as never,
    () => now,
    {} as never,
    new PayoutReadService(db),
    settings,
  );
}

async function payable() {
  const v = await vendor();
  const bill = await approvedBill(v.id);
  const request = await requestFor(v.id, v.bankId, bill.openItemId);
  return { v, bill, request };
}

async function recordAndConfirm(request: PaymentRequest, amount = '300.00') {
  const recorder = payoutsAs(users.accountant, 'accountant');
  const confirmer = payoutsAs(users.finance, 'finance');
  const recorded = await recorder.record(
    {
      ...recordBody(request, amount, `S09-${randomUUID().slice(0, 8)}`),
      proofDocumentIds: [await proof(request.id)],
    },
    randomUUID(),
  );
  const confirmed = await confirmer.confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID());
  return { recorded, confirmed, confirmer };
}

describe('vendor portal real payment status (F11)', () => {
  it('R1 shows a confirmed F11 payment and leaves a recorded payout hidden', async () => {
    const { v, bill, request } = await payable();
    const portal = vendorPortal();
    setPortalVendor(v.id);

    const recorded = await payoutsAs(users.accountant, 'accountant').record(
      {
        ...recordBody(request, '300.00', 'S09-R1'),
        proofDocumentIds: [await proof(request.id)],
      },
      randomUUID(),
    );
    await expect(portal.getBill(bill.id)).resolves.toMatchObject({
      status: 'approved_for_payment',
      paidAmount: '0.00',
      lastPaidOn: null,
      paymentStatusShown: true,
      payments: [],
    });

    await payoutsAs(users.finance, 'finance').confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    await expect(portal.getBill(bill.id)).resolves.toMatchObject({
      status: 'partly_paid',
      paidAmount: '300.00',
      lastPaidOn: PAID_ON,
      tdsAmount: '0.00',
      paymentStatusShown: true,
      payments: [{ paidOn: PAID_ON, amount: '300.00', reference: 'S09-R1' }],
    });
  });

  it('R2 removes a reversed F11 payment from the vendor view', async () => {
    const { v, bill, request } = await payable();
    const portal = vendorPortal();
    setPortalVendor(v.id);
    const { recorded, confirmed, confirmer } = await recordAndConfirm(request);

    await expect(portal.getBill(bill.id)).resolves.toMatchObject({
      status: 'partly_paid',
      paidAmount: '300.00',
      payments: [{ amount: '300.00' }],
    });
    await confirmer.reverseCommand(
      recorded.id,
      { expectedVersion: confirmed.version, reason: 'S09 integration reversal' },
      randomUUID(),
    );

    await expect(portal.getBill(bill.id)).resolves.toMatchObject({
      status: 'approved_for_payment',
      paidAmount: '0.00',
      lastPaidOn: null,
      paymentStatusShown: true,
      payments: [],
    });
  });
});
