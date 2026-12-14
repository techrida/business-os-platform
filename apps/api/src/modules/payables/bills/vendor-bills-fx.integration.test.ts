// Integration tests of foreign-currency vendor bills (P7 unit F15, tests X1 to X3) on a real Postgres
// (Testcontainers, needs Docker).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payables/bills/vendor-bills-fx.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  GL_ACCOUNT_ROLES,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  createCompanyBankAccount,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  glAccountLinks,
  glAccountRoles,
  glAccounts,
  glBooks,
  journalLines,
  journals,
  openItems,
  postingEvents,
  postingRuleSets,
  postingRules,
  scoped,
  vendorBills,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ForbiddenException, Global, HttpException, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { UserDirectory } from '../../../platform/authz/user-directory';
import { CoreConfig } from '../../../platform/config/config';
import {
  DB,
  PG_POOL,
  TenantRunner,
  type Db,
  type DbTransaction,
} from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import { OUTBOX_QUEUE } from '../../../platform/notify/notify.constants';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlEngineModule } from '../../gl/engine/gl-engine.module';
import { GL_POST_QUEUE } from '../../gl/engine/gl-post.constants';
import { GlPosterService } from '../../gl/engine/gl-poster.service';
import { TieOutRegistry } from '../../gl/engine/tie-out.registry';
import { GlLoadersModule } from '../../gl/loaders/gl-loaders.module';
import { postingRuleTemplate } from '../../gl/templates/default-rules';
import { LedgerService } from '../../ledger/ledger.service';
import {
  PayoutDocumentOwnerPolicy,
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
} from '../../payouts/payout-owner.policy';
import { PayoutReadService } from '../../payouts/payout-read.service';
import { PayoutsService } from '../../payouts/payouts.service';
import { VendorPayeeHandler } from '../../payouts/vendor-payee.handler';
import { VENDOR_BILL_DOCUMENT_TYPE, VENDOR_BILL_WORKFLOW_SPEC } from './vendor-bill.rules';
import { VendorBillSubject } from './vendor-bill.subject';
import { VendorBillsService } from './vendor-bills.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const INVOICE_DATE = '2026-11-09';

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let moduleRef: TestingModule;
let poster: GlPosterService;
let tieOutRegistry: TieOutRegistry;
let ledger: LedgerService;
let payoutsService: PayoutsService;
let scopeA: TxScope;
let approvals: ApprovalsService;
let subject: VendorBillSubject;
let service: VendorBillsService;
let vatCode = '';
let expenseAccountId = '';

const U = { proc: '', acct: '', acct2: '', fin: '', mgmt: '', founder: '' };
const roles: Partial<Record<RoleKey, string[]>> = {};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { userId: string; role: RoleKey } = { userId: '', role: 'accountant' };
const as = (userId: string, role: RoleKey) => {
  current.userId = userId;
  current.role = role;
};
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeA,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: scopeA,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-fx-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const d = can(principalNow(), action, ref);
    if (!d.allowed) {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
    }
  },
};
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scopeA, systemActor('test'), fn);

async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}
const codeOf = (e: HttpException) => (e.getResponse() as { code?: string }).code;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };

  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId, roleKeys: [roleKey] }))
      .userId;
  U.proc = await staff('procurement');
  U.acct = await staff('accountant');
  U.acct2 = await staff('accountant');
  U.fin = await staff('finance');
  U.mgmt = await staff('management');
  U.founder = await staff('founder');
  roles.accountant = [U.acct, U.acct2];
  roles.finance = [U.fin];
  roles.management = [U.mgmt];
  roles.founder = [U.founder];

  const vat = await exec(
    scopeA,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scopeA.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01') RETURNING id`,
  );
  vatCode = (vat.rows[0] as { id: string }).id;
  expenseAccountId = (await createExpenseAccount(appPool, scopeA)).id;

  const audit = new AuditService(db);
  as(U.founder, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const adminPublisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  await admin.createWorkflow({
    key: VENDOR_BILL_DOCUMENT_TYPE,
    name: 'Vendor bill',
    spec: VENDOR_BILL_WORKFLOW_SPEC,
  });
  await adminPublisher.publish(VENDOR_BILL_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => now);
  ledger = new LedgerService();
  subject = new VendorBillSubject(audit, () => now, ledger);
  approvals.registerSubject(subject);
  service = new VendorBillsService(
    db,
    approvals,
    audit,
    new SettingsService(db),
    caller,
    () => now,
    ledger,
    new NumberingService(),
  );

  const docs = new DocumentsService(db, {} as never, {} as never, {} as never, authz, audit);
  docs.registerOwner(
    new PayoutDocumentOwnerPolicy(drizzlePayoutHeadLoader(db), drizzlePayoutProofFrozen(db)),
  );
  payoutsService = new PayoutsService(
    db,
    audit,
    authz as unknown as AuthzService,
    caller,
    docs,
    new EventsService(),
    ledger,
    new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
    notify as unknown as NotifyService,
    new NumberingService(),
    new PayoutReadService(db),
  );
  payoutsService.registerPayeeHandler(new VendorPayeeHandler(ledger));

  const noopQueue = { add: () => Promise.resolve(), close: () => Promise.resolve() };
  @Global()
  @Module({
    imports: [
      BullModule.forRoot({
        connection: { host: '127.0.0.1', port: 1, lazyConnect: true, enableOfflineQueue: false },
      }),
    ],
    providers: [
      { provide: DB, useValue: db },
      { provide: PG_POOL, useValue: appPool },
      { provide: CoreConfig, useValue: {} },
      { provide: UserDirectory, useValue: directory },
      TenantRunner,
    ],
    exports: [DB, PG_POOL, CoreConfig, UserDirectory, TenantRunner, BullModule],
  })
  class TestPlatformModule {}

  moduleRef = await Test.createTestingModule({
    imports: [TestPlatformModule, GlEngineModule, GlLoadersModule],
  })
    .overrideProvider(getQueueToken(GL_POST_QUEUE))
    .useValue(noopQueue)
    .overrideProvider(getQueueToken(OUTBOX_QUEUE))
    .useValue(noopQueue)
    .compile();
  await moduleRef.init();
  poster = moduleRef.get(GlPosterService);
  tieOutRegistry = moduleRef.get(TieOutRegistry);
});

afterAll(async () => {
  await moduleRef?.close();
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
  as(U.acct, 'accountant');
});

let panSeq = 0;
async function vendor(): Promise<string> {
  const { partyId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'vendor',
    organizationId: scopeA.organizationId,
  });
  await exec(
    scopeA,
    sql`INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
        VALUES (${partyId}, ${scopeA.tenantId}, ${`FX Vendor ${partyId.slice(0, 6)}`},
                ${String(600_000_000 + (panSeq += 1))}, 'approved', ${U.proc}, ${U.mgmt})`,
  );
  await exec(
    scopeA,
    sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${partyId}, true)`,
  );
  return partyId;
}

async function doc(vendorId: string): Promise<string> {
  const { rows } = await exec(
    scopeA,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'vendor_bill_intake', ${vendorId}) RETURNING id`,
  );
  const documentId = (rows[0] as { id: string }).id;
  await exec(
    scopeA,
    sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
          declared_mime, size_bytes, storage_key, status)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${documentId}, 1, 'invoice.pdf',
                'application/pdf', 1024, ${`${scopeA.tenantId}/${randomUUID()}`}, 'clean')`,
  );
  return documentId;
}

async function approveBill(billId: string) {
  const submitted = await service.submit(billId, randomUUID());
  expect(submitted.status).toBe('pending_approval');
  const requestId = submitted.approvalRequestId!;
  const versionOf = async () =>
    (
      await read((tx) =>
        tx
          .select({ version: approvalRequests.version })
          .from(approvalRequests)
          .where(eq(approvalRequests.id, requestId)),
      )
    )[0]!.version;

  as(U.acct2, 'accountant');
  await approvals.act(
    requestId,
    { action: 'approve', expectedVersion: await versionOf() },
    randomUUID(),
  );
  as(U.fin, 'finance');
  await approvals.act(
    requestId,
    { action: 'approve', expectedVersion: await versionOf() },
    randomUUID(),
  );
  as(U.acct, 'accountant');
}

describe('foreign-currency vendor bills', () => {
  it('X1 a USD bill stores its rate and NPR snapshot', async () => {
    const v = await vendor();
    const created = await service.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `USD-${randomUUID().slice(0, 8)}`,
        invoiceDate: INVOICE_DATE,
        currency: 'USD',
        fxRate: '133.250000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: INVOICE_DATE,
        documentId: await doc(v),
        lines: [
          {
            accountId: expenseAccountId,
            quantity: '1',
            unitPrice: '100.00',
            taxCodeId: vatCode,
          },
        ],
      },
      randomUUID(),
    );

    expect(created.currency).toBe('USD');
    expect(created.payableTotal).toBe('113.00');
    expect(created.payableTotalNpr).toBe('15057.25');
    expect(created.fxRate).toBe('133.250000');
    expect(created.fxSource).toBe('Nepal Rastra Bank');
    expect(created.fxDate).toBe(INVOICE_DATE);
  });

  it.each([
    { missing: 'fxRate', patch: { fxSource: 'Nepal Rastra Bank', fxDate: INVOICE_DATE } },
    { missing: 'fxSource', patch: { fxRate: '133.250000', fxDate: INVOICE_DATE } },
    { missing: 'fxDate', patch: { fxRate: '133.250000', fxSource: 'Nepal Rastra Bank' } },
  ])('X2 a foreign bill without a full rate is refused (missing $missing)', async ({ patch }) => {
    const v = await vendor();
    const err = await httpErrorOf(
      service.create(
        {
          vendorPartyId: v,
          kind: 'bill',
          vendorInvoiceNo: `FX-MISS-${randomUUID().slice(0, 8)}`,
          invoiceDate: INVOICE_DATE,
          currency: 'USD',
          ...patch,
          documentId: await doc(v),
          lines: [
            {
              accountId: expenseAccountId,
              quantity: '1',
              unitPrice: '100.00',
              taxCodeId: vatCode,
            },
          ],
        },
        randomUUID(),
      ),
    );
    expect(err.getStatus()).toBe(422);
    expect(codeOf(err)).toBe('FX_RATE_REQUIRED');
  });

  it('X3 approval keeps the snapshot and opens the item at the bill rate', async () => {
    const v = await vendor();
    const created = await service.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `USD-APPR-${randomUUID().slice(0, 8)}`,
        invoiceDate: INVOICE_DATE,
        currency: 'USD',
        fxRate: '133.250000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: INVOICE_DATE,
        documentId: await doc(v),
        lines: [
          {
            accountId: expenseAccountId,
            quantity: '1',
            unitPrice: '100.00',
            taxCodeId: vatCode,
          },
        ],
      },
      randomUUID(),
    );

    await approveBill(created.id);

    const [row] = await read((tx) =>
      tx
        .select()
        .from(vendorBills)
        .where(scoped(scopeA).where(vendorBills, eq(vendorBills.id, created.id))),
    );
    expect(row?.status).toBe('approved');
    expect(row?.payableTotalNpr).toBe('15057.25');

    const [item] = await read((tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(scopeA).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, created.id)),
          ),
        ),
    );
    expect(item?.currency).toBe('USD');
    expect(item?.amount).toBe('113.00');
    expect(item?.amountNpr).toBe('15057.25');
    expect(item?.fxRate).toBe('133.250000');
  });

  it('X4 a payout at another rate posts the realized difference', async () => {
    const t = await createTenantWithEntity(appPool);
    const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
    const savedScope = scopeA;
    const savedRoles = { ...roles };
    scopeA = scope;
    try {
      const staff = async (roleKey: RoleKey) =>
        (await createStaffUser(appPool, { ...scope, idpOrgId: t.idpOrgId, roleKeys: [roleKey] }))
          .userId;
      const uProc = await staff('procurement');
      const uAcct = await staff('accountant');
      const uAcct2 = await staff('accountant');
      const uFin = await staff('finance');
      const uFin2 = await staff('finance');
      const uMgmt = await staff('management');
      const uFounder = await staff('founder');
      roles.accountant = [uAcct, uAcct2];
      roles.finance = [uFin, uFin2];
      roles.management = [uMgmt];
      roles.founder = [uFounder];

      const vat = await exec(
        scope,
        sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
            VALUES (${scope.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01') RETURNING id`,
      );
      const localVatCode = (vat.rows[0] as { id: string }).id;
      const localExpenseId = (await createExpenseAccount(appPool, scope)).id;
      const usdBank = await createCompanyBankAccount(appPool, {
        ...scope,
        name: 'USD Operating',
        last4: 'USD4',
        currency: 'USD',
      });

      const fxRealizedAccountId = await withTx(db, scope, systemActor('test'), async (tx) => {
        await tx.insert(glBooks).values({
          ...scope,
          state: 'trial',
          currentGeneration: 1,
        });
        let realizedId = '';
        for (const role of GL_ACCOUNT_ROLES) {
          const normalSide =
            role.accountType === 'asset' || role.accountType === 'expense' ? 'debit' : 'credit';
          const isControl =
            role.key === 'ar_control' ||
            role.key === 'customer_advances' ||
            role.key === 'ap_control' ||
            role.key === 'vendor_advances';
          const [acc] = await tx
            .insert(glAccounts)
            .values({
              ...scope,
              code: `R-${role.key}`,
              name: role.label,
              type: role.accountType,
              normalSide,
              isControl,
              effectiveFrom: '2000-01-01',
            })
            .returning({ id: glAccounts.id });
          await tx.insert(glAccountRoles).values({
            ...scope,
            roleKey: role.key,
            glAccountId: acc!.id,
            effectiveFrom: '2000-01-01',
          });
          if (role.key === 'fx_realized') realizedId = acc!.id;
        }
        const [expenseGl] = await tx
          .insert(glAccounts)
          .values({
            ...scope,
            code: 'E-1',
            name: 'Operating Expense',
            type: 'expense',
            normalSide: 'debit',
            effectiveFrom: '2000-01-01',
          })
          .returning({ id: glAccounts.id });
        await tx.insert(glAccountLinks).values({
          ...scope,
          ownerType: 'expense_account',
          ownerId: localExpenseId,
          purpose: 'expense',
          glAccountId: expenseGl!.id,
        });
        const [bankGl] = await tx
          .insert(glAccounts)
          .values({
            ...scope,
            code: 'B-USD',
            name: 'USD Bank',
            type: 'asset',
            normalSide: 'debit',
            effectiveFrom: '2000-01-01',
          })
          .returning({ id: glAccounts.id });
        await tx.insert(glAccountLinks).values({
          ...scope,
          ownerType: 'company_bank_account',
          ownerId: usdBank.id,
          purpose: 'bank',
          glAccountId: bankGl!.id,
        });
        const [ruleSet] = await tx
          .insert(postingRuleSets)
          .values({
            ...scope,
            version: 1,
            status: 'draft',
            isExample: true,
            createdBy: uFin,
          })
          .returning({ id: postingRuleSets.id });
        await tx.insert(postingRules).values(
          postingRuleTemplate().map((rule) => ({
            ...scope,
            ruleSetId: ruleSet!.id,
            eventType: rule.eventType,
            componentKey: rule.componentKey,
            lineNo: rule.lineNo,
            side: rule.side,
            accountSource: rule.accountSource,
            roleKey: rule.roleKey ?? null,
            linkPurpose: rule.linkPurpose ?? null,
            glAccountId: rule.glAccountId ?? null,
            condition: rule.condition ?? null,
            carryDimensions: [...rule.carryDimensions],
            memoTemplate: rule.memoTemplate ?? null,
          })),
        );
        await tx
          .update(postingRuleSets)
          .set({ status: 'active', effectiveFrom: '2000-01-01', activatedAt: new Date() })
          .where(eq(postingRuleSets.id, ruleSet!.id));
        return realizedId;
      });

      const audit = new AuditService(db);
      as(uFounder, 'founder');
      const admin = new ApprovalsAdminService(db, audit, caller, () => now);
      const adminPublisher = new ApprovalsAdminService(
        db,
        audit,
        asSecondPerson(caller),
        () => now,
      );
      await admin.createWorkflow({
        key: VENDOR_BILL_DOCUMENT_TYPE,
        name: 'Vendor bill',
        spec: VENDOR_BILL_WORKFLOW_SPEC,
      });
      await adminPublisher.publish(VENDOR_BILL_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

      const { partyId: v } = await createParty(appPool, {
        tenantId: scope.tenantId,
        kind: 'vendor',
        organizationId: scope.organizationId,
      });
      await exec(
        scope,
        sql`INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
            VALUES (${v}, ${scope.tenantId}, 'USD Vendor', ${String(610_000_000 + (panSeq += 1))},
                    'approved', ${uProc}, ${uMgmt})`,
      );
      await exec(
        scope,
        sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
            VALUES (${scope.tenantId}, ${scope.organizationId}, ${v}, true)`,
      );
      const vendorBankId = randomUUID();
      await exec(
        scope,
        sql`INSERT INTO app.vendor_bank_accounts (id, tenant_id, vendor_id, bank_name, account_name,
              account_number_enc, account_fingerprint, last4, status, proposed_by, proposed_via)
            VALUES (${vendorBankId}, ${scope.tenantId}, ${v}, 'Nabil Bank', 'USD Vendor',
                    decode('00', 'hex'), ${`fp-${randomUUID()}`}, '4321', 'proposed', ${uProc}, 'staff')`,
      );

      as(uAcct, 'accountant');
      const bill = await service.create(
        {
          vendorPartyId: v,
          kind: 'bill',
          vendorInvoiceNo: `USD-PAY-${randomUUID().slice(0, 8)}`,
          invoiceDate: INVOICE_DATE,
          currency: 'USD',
          fxRate: '133.250000',
          fxSource: 'Nepal Rastra Bank',
          fxDate: INVOICE_DATE,
          documentId: await doc(v),
          lines: [
            {
              accountId: localExpenseId,
              quantity: '1',
              unitPrice: '100.00',
              taxCodeId: localVatCode,
            },
          ],
        },
        randomUUID(),
      );
      const submitted = await service.submit(bill.id, randomUUID());
      const reqId = submitted.approvalRequestId!;
      const reqVer = async () =>
        (
          await withTx(db, scope, systemActor('test'), (tx) =>
            tx
              .select({ version: approvalRequests.version })
              .from(approvalRequests)
              .where(eq(approvalRequests.id, reqId)),
          )
        )[0]!.version;
      as(uAcct2, 'accountant');
      await approvals.act(
        reqId,
        { action: 'approve', expectedVersion: await reqVer() },
        randomUUID(),
      );
      as(uFin, 'finance');
      await approvals.act(
        reqId,
        { action: 'approve', expectedVersion: await reqVer() },
        randomUUID(),
      );

      const [billItem] = await withTx(db, scope, systemActor('test'), (tx) =>
        tx
          .select()
          .from(openItems)
          .where(
            scoped(scope).where(
              openItems,
              and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, bill.id)),
            ),
          ),
      );
      const prId = randomUUID();
      await exec(
        scope,
        sql`INSERT INTO app.payment_requests (id, tenant_id, organization_id, vendor_id, payment_type,
              currency, total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status,
              requested_by)
            VALUES (${prId}, ${scope.tenantId}, ${scope.organizationId}, ${v}, 'settlement', 'USD', 113.00,
                    ${usdBank.id}, ${vendorBankId}, '4321', 'approved', ${uFin2})`,
      );
      const prLineRes = await exec(
        scope,
        sql`INSERT INTO app.payment_request_lines (tenant_id, organization_id, payment_request_id, line_no,
              open_item_id, amount)
            VALUES (${scope.tenantId}, ${scope.organizationId}, ${prId}, 1, ${billItem!.id}, 113.00)
            RETURNING id`,
      );
      const prLineId = (prLineRes.rows[0] as { id: string }).id;
      const proofRes = await exec(
        scope,
        sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
            VALUES (${scope.tenantId}, ${scope.organizationId}, 'payout', ${prId}) RETURNING id`,
      );
      const proofId = (proofRes.rows[0] as { id: string }).id;
      await exec(
        scope,
        sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
              declared_mime, size_bytes, storage_key, status)
            VALUES (${scope.tenantId}, ${scope.organizationId}, ${proofId}, 1, 'slip.pdf',
                    'application/pdf', 1024, ${`${scope.tenantId}/${randomUUID()}`}, 'clean')`,
      );

      as(uAcct, 'accountant');
      const recorded = await payoutsService.record(
        {
          paymentRequestId: prId,
          method: 'bank_transfer',
          paidOn: INVOICE_DATE,
          fxRate: '135.000000',
          fxSource: 'Nepal Rastra Bank',
          fxDate: INVOICE_DATE,
          proofDocumentIds: [proofId],
          lines: [
            {
              sourceKind: 'payment_request_line',
              paymentRequestLineId: prLineId,
              amount: '113.00',
            },
          ],
        },
        randomUUID(),
      );
      as(uFin, 'finance');
      await payoutsService.confirmCommand(
        recorded.id,
        { expectedVersion: recorded.version },
        randomUUID(),
      );

      expect((await service.get(bill.id)).status).toBe('paid');

      const events = await withTx(db, scope, systemActor('test'), (tx) =>
        tx
          .select({ id: postingEvents.id })
          .from(postingEvents)
          .where(scoped(scope).where(postingEvents))
          .orderBy(asc(postingEvents.createdAt), asc(postingEvents.id)),
      );
      for (const evt of events) {
        await poster.postOne(scope, evt.id);
      }

      const [allocJournal] = await withTx(db, scope, systemActor('test'), (tx) =>
        tx
          .select()
          .from(journals)
          .where(scoped(scope).where(journals, eq(journals.sourceType, 'allocation'))),
      );
      expect(allocJournal).toBeDefined();
      const lines = await withTx(db, scope, systemActor('test'), (tx) =>
        tx
          .select()
          .from(journalLines)
          .where(scoped(scope).where(journalLines, eq(journalLines.journalId, allocJournal!.id))),
      );
      const fxLine = lines.find((l) => l.componentKey === 'fx_loss');
      expect(fxLine).toMatchObject({
        glAccountId: fxRealizedAccountId,
        debitNpr: '197.75',
        creditNpr: '0.00',
      });

      const t5 = tieOutRegistry.checks().find((c) => c.key === 'T5')!;
      const t5Result = await withTx(db, scope, systemActor('test'), (tx) =>
        t5.run(tx, scope, '2026-11-30'),
      );
      expect(t5Result.left).toBe(t5Result.right);
    } finally {
      Object.assign(roles, savedRoles);
      scopeA = savedScope;
      as(U.acct, 'accountant');
    }
  });

  it('X5 the VAT register shows a USD bill in rupees', async () => {
    const v = await vendor();
    const usdBill = await service.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `USD-REG-${randomUUID().slice(0, 8)}`,
        invoiceDate: '2026-10-10',
        currency: 'USD',
        fxRate: '133.250000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: '2026-10-10',
        documentId: await doc(v),
        lines: [
          {
            accountId: expenseAccountId,
            quantity: '1',
            unitPrice: '100.00',
            taxCodeId: vatCode,
          },
        ],
      },
      randomUUID(),
    );
    await approveBill(usdBill.id);

    const nprBill = await service.create(
      {
        vendorPartyId: v,
        kind: 'bill',
        vendorInvoiceNo: `NPR-REG-${randomUUID().slice(0, 8)}`,
        invoiceDate: '2026-10-11',
        currency: 'NPR',
        documentId: await doc(v),
        lines: [
          {
            accountId: expenseAccountId,
            quantity: '1',
            unitPrice: '500.00',
            taxCodeId: vatCode,
          },
        ],
      },
      randomUUID(),
    );
    await approveBill(nprBill.id);

    const reg = await service.vatRegister('2026-10-01', '2026-10-31');
    const usdRow = reg.rows.find((r) => r.vendorBillId === usdBill.id);
    const nprRow = reg.rows.find((r) => r.vendorBillId === nprBill.id);
    expect(usdRow).toMatchObject({ taxableAmount: '13325.00', vatAmount: '1732.25' });
    expect(nprRow).toMatchObject({ taxableAmount: '500.00', vatAmount: '65.00' });
  });
});
