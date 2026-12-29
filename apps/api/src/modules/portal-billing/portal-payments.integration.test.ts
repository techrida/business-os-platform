// Integration test of the portal payments routes (P3 U13 part 3) on a real postgres:16-alpine (Testcontainers, needs
// Docker in WSL).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/portal-billing/portal-payments.integration.test.ts
//
// Real: every migration as bos_owner, every query as bos_app, the controller's handlers called inside a request store
// bound to the caller's principal (as the tenancy interceptor binds it; the routes' @Can is checked by
// route-policy.check.test.ts once AppModule imports the module), PortalPaymentsService, the PaymentsService it calls
// with the real AuthzService (`portal.payment.submit` on the caller's party), DocumentsService with the real
// `payment_intake` owner policy, the portal proof upload route, the ScanProcessor talking the clamd protocol to
// fake-clamd, and the idempotency table. Fakes: the BullMQ scan queue (the test hands the captured job to the
// processor), notify, and a second PaymentsService with a no-op authz that only seeds the staff-recorded payments.
//
// It pins: a submit lands a `submitted` payment on channel `portal` for the caller's party only, and the strict body
// schema refuses a `customerId`; a proof uploaded by customer A and submitted by customer B is a 422 `invalid_proof`;
// the list shows only the caller's payments, newest first, as the nine-field whitelist with no staff field; a staff
// principal and a caller acting in a non-default entity are refused.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import {
  PortalPaymentListItemSchema,
  type Permission,
  type PortalSubmitPaymentBody,
  type Scope,
  type SubmitPaymentBody,
} from '@bos/contracts';
import {
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
  settings,
} from '@bos/db';
import { HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Request, Response } from 'express';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { RoleCache } from '../../platform/authz/role-cache';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { ClamdClient } from '../../platform/documents/clamd.client';
import type { ScanJobData } from '../../platform/documents/documents.ports';
import { DocumentsService } from '../../platform/documents/documents.service';
import { startFakeClamd, type FakeClamd } from '../../platform/documents/fake-clamd';
import { ScanProcessor } from '../../platform/documents/scan.processor';
import { SignedLinks, type LinkStore } from '../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../platform/documents/storage.adapter';
import type { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import type { SettingsService } from '../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { PaymentProofsService } from '../payment-proofs/payment-proofs.service';
import { PortalPaymentProofsController } from '../payment-proofs/portal-payment-proofs.controller';
import { LedgerService } from '../ledger/ledger.service';
import {
  drizzleCustomerPartyLoader,
  PaymentIntakeOwnerPolicy,
} from '../payments/payment-owner.policy';
import { notifyPaymentDecision } from '../payments/notify-decision';
import { PaymentsService } from '../payments/payments.service';
import { PortalCaller, PortalTxActor } from '../portal/portal.caller';
import { PortalKybController, PortalKybService } from './portal-kyb.controller';
import { PortalPaymentsController } from './portal-payments.controller';
import { PortalPaymentsService } from './portal-payments.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const NOW = new Date('2026-11-09T06:00:00Z');

const PDF = () => Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

/** The nine keys of the portal whitelist, sorted. */
const WHITELIST = [
  'amount',
  'bankReference',
  'currency',
  'id',
  'method',
  'number',
  'receivedOn',
  'rejectionReason',
  'status',
];

class MemoryStore implements LinkStore {
  claim(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let pool: Pool;
let db: Db;
let storageRoot: string;
let fakeClamd: FakeClamd;
let processor: ScanProcessor;
let staffPayments: PaymentsService;
let payments: PortalPaymentsController;
let proofs: PortalPaymentProofsController;
let kyb: PortalKybController;

const queue = { add: vi.fn().mockResolvedValue({}) };
const notify = { notifyUser: vi.fn().mockResolvedValue(undefined) };
const paymentNotify = {
  notifyUser: vi.fn().mockResolvedValue(undefined),
  notifyEmail: vi.fn().mockResolvedValue(undefined),
  nudge: vi.fn().mockResolvedValue(undefined),
};
const seedActor = systemActor('portal-payments-test-seed');

interface World {
  /** The tenant's default entity. */
  scope: TxScope;
  /** A second, non-default legal entity of the same tenant. */
  entityB: string;
  /** The caller: a portal user of `party`. */
  me: Principal;
  party: string;
  /** Another customer of the same tenant, with its own portal user. */
  stranger: Principal;
  strangerParty: string;
  /** A staff user of the default entity who decides payments. */
  staff: string;
}

function customerPrincipal(
  scope: TxScope,
  userId: string,
  party: string,
  idpOrgId: string,
): Principal {
  return {
    userId,
    zitadelUserId: `zitadel-${userId}`,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    orgKind: 'customer',
    partyId: party,
    idpOrgId,
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>([
      ['portal.invoice.read', 'customer_org'],
      ['portal.payment.submit', 'customer_org'],
    ]),
  };
}

async function newWorld(kybStatus: string | null = 'approved'): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(pool);
  const scope = { tenantId, organizationId };
  const entityB = randomUUID();
  await withTx(db, scope, seedActor, (tx) =>
    tx.execute(sql`
      INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
      VALUES (${entityB}, ${tenantId}, ${entityB}, ${`E-${entityB}`}, ${`E-${entityB.slice(0, 8)}`},
              ${`E-${entityB}`}, false)`),
  );
  const mine = await createParty(pool, { tenantId, kind: 'customer' });
  const theirs = await createParty(pool, { tenantId, kind: 'customer' });
  const meUser = await createPortalUser(pool, { tenantId, idpOrgId: mine.idpOrgId });
  const strangerUser = await createPortalUser(pool, { tenantId, idpOrgId: theirs.idpOrgId });
  const staff = await createStaffUser(pool, { tenantId, organizationId, idpOrgId });
  if (kybStatus !== null) {
    const submitted =
      kybStatus === 'submitted' || kybStatus === 'approved' || kybStatus === 'rejected';
    const decided = kybStatus === 'approved' || kybStatus === 'rejected';
    await withTx(db, scope, seedActor, (tx) =>
      tx.execute(sql`
        INSERT INTO app.verification_cases
          (tenant_id, party_id, party_kind, status, submitted_by_user_id, submitted_at,
           reviewer_user_id, decided_at, reason)
        VALUES
          (${tenantId}, ${mine.partyId}, 'customer', ${kybStatus},
           ${submitted ? meUser.userId : null}, ${submitted ? NOW : null},
           ${decided ? strangerUser.userId : null}, ${decided ? NOW : null},
           ${kybStatus === 'rejected' ? 'Documents incomplete' : null}),
          (${tenantId}, ${theirs.partyId}, 'customer', ${kybStatus},
           ${submitted ? strangerUser.userId : null}, ${submitted ? NOW : null},
           ${decided ? meUser.userId : null}, ${decided ? NOW : null},
           ${kybStatus === 'rejected' ? 'Documents incomplete' : null})`),
    );
  }
  return {
    scope,
    entityB,
    me: customerPrincipal(scope, meUser.userId, mine.partyId, mine.idpOrgId),
    party: mine.partyId,
    stranger: customerPrincipal(scope, strangerUser.userId, theirs.partyId, theirs.idpOrgId),
    strangerParty: theirs.partyId,
    staff: staff.userId,
  };
}

async function setKyb(w: World, partyId: string, status: string | null): Promise<void> {
  await withTx(db, w.scope, seedActor, (tx) =>
    status === null
      ? tx.execute(sql`
          DELETE FROM app.verification_cases
          WHERE tenant_id = ${w.scope.tenantId} AND party_id = ${partyId}`)
      : tx.execute(sql`
          UPDATE app.verification_cases
             SET status = ${status},
                 reason = ${status === 'rejected' ? 'Documents incomplete' : null}
           WHERE tenant_id = ${w.scope.tenantId} AND party_id = ${partyId}`),
  );
}

/** Runs `fn` as the HTTP request of `p`, as the tenancy interceptor binds it. */
function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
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
    return fn();
  });
}

/** A raw PUT body as Express hands it to the handler: the request stream itself, with its Content-Length. */
function rawRequest(bytes: Buffer): Request {
  return Object.assign(Readable.from(bytes), {
    headers: { 'content-length': String(bytes.length) },
  }) as unknown as Request;
}

/** The status and response body of a refusal, or a marker when the call did not refuse. */
const refusal = (call: Promise<unknown>): Promise<string> =>
  call.then(
    () => 'resolved',
    (e: unknown) =>
      e instanceof HttpException
        ? `${e.getStatus()} ${JSON.stringify(e.getResponse())}`
        : `other: ${e instanceof Error ? e.message : 'not an Error'}`,
  );

/** Uploads a PDF as `p` through the portal proof route and has fake-clamd scan it clean. Returns the document id. */
async function cleanProof(p: Principal): Promise<string> {
  const bytes = PDF();
  const created = await asCaller(p, () =>
    proofs.create({
      filename: 'bank-slip.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: bytes.length,
    }),
  );
  await asCaller(p, () => proofs.upload(created.documentId, created.versionId, rawRequest(bytes)));
  const call = queue.add.mock.calls.find(
    (c) => (c[1] as ScanJobData).versionId === created.versionId,
  );
  if (call === undefined) throw new Error(`no scan was queued for ${created.versionId}`);
  expect(await processor.scanVersion(call[1] as ScanJobData, true)).toBe('clean');
  return created.documentId;
}

const bodyOf = (
  documentId: string,
  extra: Partial<PortalSubmitPaymentBody> = {},
): PortalSubmitPaymentBody => ({
  currency: 'NPR',
  amount: '600.00',
  tdsWithheld: '0.00',
  method: 'bank_transfer',
  receivedOn: '2026-11-08',
  bankReference: 'TXN-1001',
  proofDocumentIds: [documentId],
  intendedInvoiceIds: [],
  ...extra,
});

const submitAs = (p: Principal, body: unknown, key: string = randomUUID()) =>
  // async: a handler that throws before it returns a promise (the 400s) must still reject, as Nest turns it into a response.
  asCaller(p, async () => payments.submit(key, body));

const listAs = (p: Principal, query: Record<string, string> = {}) =>
  asCaller(p, async () => payments.list(query, { setHeader: vi.fn() } as unknown as Response));

/** A payment the staff recorded for `party` (channel staff), seeded through a PaymentsService with a no-op authz. */
async function seedStaffPayment(w: World, party: string, documentId: string, amount: string) {
  const body: SubmitPaymentBody = {
    customerId: party,
    currency: 'NPR',
    amount,
    tdsWithheld: '0.00',
    method: 'cheque',
    receivedOn: '2026-11-07',
    bankReference: 'CHQ-77',
    proofDocumentIds: [documentId],
    intendedInvoiceIds: [],
  };
  const actor = { kind: 'user' as const, id: w.me.userId, correlationId: `it-${randomUUID()}` };
  return staffPayments.submit(w.scope, actor, body, 'staff', randomUUID());
}

/** Turns outbound.payment_notices on or off for the world's entity (the next settings version). */
async function switchNotices(w: World, on: boolean): Promise<void> {
  await withTx(db, w.scope, seedActor, async (tx) => {
    const { rows } = await tx.execute<{ next: number }>(sql`
      SELECT coalesce(max(version), 0) + 1 AS next FROM app.settings
       WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
         AND key = 'outbound.payment_notices'`);
    await tx.insert(settings).values({
      ...w.scope,
      key: 'outbound.payment_notices',
      version: rows[0]!.next,
      value: on,
    });
  });
}

const staffActor = (w: World) => ({
  kind: 'user' as const,
  id: w.staff,
  correlationId: `it-${randomUUID()}`,
});

async function versionOf(paymentId: string): Promise<number> {
  const { rows } = await pool.query<{ version: number }>(
    'SELECT version FROM app.payments WHERE id = $1',
    [paymentId],
  );
  return rows[0]!.version;
}

/** Finance rejects the payment with `reason` at its current version. */
async function rejectAs(w: World, paymentId: string, reason: string, key: string = randomUUID()) {
  return staffPayments.reject(
    w.scope,
    staffActor(w),
    paymentId,
    { expectedVersion: await versionOf(paymentId), reason },
    key,
  );
}

async function verifyAs(w: World, paymentId: string) {
  return staffPayments.verify(
    w.scope,
    staffActor(w),
    paymentId,
    { expectedVersion: await versionOf(paymentId) },
    randomUUID(),
  );
}

async function sharedOf(paymentId: string): Promise<boolean> {
  const { rows } = await pool.query<{ shared: boolean }>(
    'SELECT rejection_reason_shared AS shared FROM app.payments WHERE id = $1',
    [paymentId],
  );
  return rows[0]!.shared;
}

async function emailOf(userId: string): Promise<string> {
  const { rows } = await pool.query<{ email: string }>(
    'SELECT email FROM app.users WHERE id = $1',
    [userId],
  );
  return rows[0]!.email;
}

/** The audit actions recorded on one payment, read as the owner (bos_app cannot read the audit schema). */
async function auditActionsOf(paymentId: string): Promise<string[]> {
  const owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  try {
    const { rows } = await owner.query<{ action: string; entity_type: string }>(
      'SELECT action, entity_type FROM audit.audit_events WHERE entity_id = $1 ORDER BY id',
      [paymentId],
    );
    return rows.filter((r) => r.entity_type === 'payments').map((r) => r.action);
  } finally {
    await owner.end();
  }
}

async function paymentRows(tenantId: string) {
  const { rows } = await pool.query<{
    id: string;
    customer_party_id: string;
    channel: string;
    status: string;
    submitted_by: string;
    organization_id: string;
  }>(
    `SELECT id, customer_party_id, channel, status, submitted_by, organization_id
       FROM app.payments WHERE tenant_id = $1 ORDER BY created_at`,
    [tenantId],
  );
  return rows;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin.end();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 12 });
  pool.on('error', () => undefined);
  db = drizzle({ client: pool });
  const audit = new AuditService(db);
  const authz = new AuthzService(db, {} as RoleCache);

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-portal-payments-it-'));
  const storage = new DiskStorageAdapter(storageRoot);
  const documents = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
    queue as unknown as Queue,
    authz,
    audit,
  );
  documents.registerOwner(new PaymentIntakeOwnerPolicy(drizzleCustomerPartyLoader(db)));
  proofs = new PortalPaymentProofsController(new PaymentProofsService(db, documents));

  fakeClamd = await startFakeClamd();
  processor = new ScanProcessor(
    db,
    storage,
    new ClamdClient({ host: fakeClamd.host, port: fakeClamd.port, timeoutMs: 5_000 }),
    audit,
    notify,
  );

  const settings = { get: () => Promise.resolve(7) } as unknown as SettingsService;
  const money = new MoneyService(db, settings);
  const numbering = new NumberingService();
  const ledger = new LedgerService();
  // The real decision for the portal path; the staff service only seeds rows.
  const realPayments = new PaymentsService(
    db,
    authz,
    money,
    numbering,
    audit,
    ledger,
    paymentNotify as unknown as NotifyService,
    () => NOW,
  );
  staffPayments = new PaymentsService(
    db,
    { assert: () => undefined } as unknown as AuthzService,
    money,
    numbering,
    audit,
    ledger,
    paymentNotify as unknown as NotifyService,
    () => NOW,
  );
  payments = new PortalPaymentsController(
    new PortalPaymentsService(new PortalCaller(), new PortalTxActor(), db, realPayments),
  );
  kyb = new PortalKybController(new PortalKybService(new PortalCaller(), db));
}, 180_000);

afterAll(async () => {
  await fakeClamd?.close();
  await pool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

beforeEach(() => {
  queue.add.mockReset().mockResolvedValue({});
});

describe('POST /v1/portal/payments', () => {
  it.each([null, 'draft', 'submitted', 'rejected', 'expired'] as const)(
    'refuses a portal payment with 403 kyb_not_verified when KYB is %s and writes nothing',
    async (status) => {
      const w = await newWorld();
      const doc = await cleanProof(w.me);
      await setKyb(w, w.party, status);

      const body = await refusal(submitAs(w.me, bodyOf(doc)));

      expect(body).toMatch(/^403 .*"code":"kyb_not_verified"/);
      expect(body).toContain('Complete KYB verification before submitting invoice payments.');
      expect(await paymentRows(w.scope.tenantId)).toHaveLength(0);
    },
  );

  it('still lists the caller payments while KYB is not approved', async () => {
    const w = await newWorld();
    const doc = await cleanProof(w.me);
    const created = await submitAs(w.me, bodyOf(doc));
    await setKyb(w, w.party, 'submitted');

    expect((await listAs(w.me)).map((p) => p.id)).toEqual([created.id]);
  });

  it('refuses a real vendor portal principal for submit, list and proof upload, and writes nothing', async () => {
    const w = await newWorld();
    const doc = await cleanProof(w.me);
    const vendor = await createParty(pool, { tenantId: w.scope.tenantId, kind: 'vendor' });
    const user = await createPortalUser(pool, {
      tenantId: w.scope.tenantId,
      idpOrgId: vendor.idpOrgId,
    });
    const principal: Principal = {
      ...w.me,
      userId: user.userId,
      idpOrgId: vendor.idpOrgId,
      partyId: vendor.partyId,
      orgKind: 'vendor',
      roles: ['vendor_user'],
    };
    const documentsBefore = await pool.query(
      'SELECT id FROM app.documents WHERE tenant_id = $1 ORDER BY id',
      [w.scope.tenantId],
    );
    expect(await refusal(submitAs(principal, bodyOf(doc)))).toMatch(/^403 .*"code":"forbidden"/);
    expect(await refusal(listAs(principal))).toMatch(/^403 .*"code":"forbidden"/);
    expect(
      await refusal(
        asCaller(principal, () =>
          proofs.create({
            filename: 'vendor-slip.pdf',
            declaredMime: 'application/pdf',
            sizeBytes: PDF().length,
          }),
        ),
      ),
    ).toMatch(/^403 /);
    expect(await paymentRows(w.scope.tenantId)).toHaveLength(0);
    expect(
      (
        await pool.query('SELECT id FROM app.documents WHERE tenant_id = $1 ORDER BY id', [
          w.scope.tenantId,
        ])
      ).rows,
    ).toEqual(documentsBefore.rows);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("lands a submitted payment on channel portal for the caller's party only", async () => {
    const w = await newWorld();
    const doc = await cleanProof(w.me);

    const created = await submitAs(w.me, bodyOf(doc));

    expect(Object.keys(created).sort()).toEqual(WHITELIST);
    expect(created).toMatchObject({
      status: 'submitted',
      number: null,
      method: 'bank_transfer',
      currency: 'NPR',
      amount: '600.00',
      receivedOn: '2026-11-08',
      bankReference: 'TXN-1001',
    });
    const rows = await paymentRows(w.scope.tenantId);
    expect(rows).toEqual([
      {
        id: created.id,
        customer_party_id: w.party,
        channel: 'portal',
        status: 'submitted',
        submitted_by: w.me.userId,
        organization_id: w.scope.organizationId,
      },
    ]);
    const { rows: links } = await pool.query<{ document_id: string }>(
      'SELECT document_id FROM app.payment_proofs WHERE payment_id = $1',
      [created.id],
    );
    expect(links).toEqual([{ document_id: doc }]);
  });

  it('refuses a body that names a customer with 400, and writes nothing', async () => {
    const w = await newWorld();
    const doc = await cleanProof(w.me);

    const naming = await refusal(submitAs(w.me, { ...bodyOf(doc), customerId: w.strangerParty }));
    const own = await refusal(submitAs(w.me, { ...bodyOf(doc), customerId: w.party }));
    const noProof = await refusal(submitAs(w.me, bodyOf(doc, { proofDocumentIds: [] })));
    const noKey = await refusal(
      asCaller(w.me, async () => payments.submit(undefined, bodyOf(doc))),
    );

    expect(naming).toMatch(/^400 /);
    expect(own).toMatch(/^400 /);
    expect(noProof).toMatch(/^400 /);
    expect(noKey).toMatch(/^400 /);
    expect(await paymentRows(w.scope.tenantId)).toHaveLength(0);
  });

  it('answers 422 invalid_proof for a proof customer A uploaded and customer B submits, and writes nothing', async () => {
    const w = await newWorld();
    const docOfA = await cleanProof(w.me);

    const refused = await refusal(submitAs(w.stranger, bodyOf(docOfA)));
    const unknown = await refusal(submitAs(w.stranger, bodyOf(randomUUID())));

    expect(refused).toMatch(/^422 .*"code":"invalid_proof"/);
    // An unknown id and another customer's id give the same body: nothing says which rule failed.
    expect(unknown).toBe(refused);
    expect(await paymentRows(w.scope.tenantId)).toHaveLength(0);
    // The proof is still A's: A can use it.
    const created = await submitAs(w.me, bodyOf(docOfA));
    expect(created.status).toBe('submitted');
  });

  it('replays the same Idempotency-Key as one payment', async () => {
    const w = await newWorld();
    const doc = await cleanProof(w.me);
    const key = randomUUID();

    const first = await submitAs(w.me, bodyOf(doc), key);
    const second = await submitAs(w.me, bodyOf(doc), key);

    expect(second).toEqual(first);
    expect(await paymentRows(w.scope.tenantId)).toHaveLength(1);
  });

  it('refuses a staff principal that holds the portal permissions (a founder) with 403, and writes nothing', async () => {
    const w = await newWorld();
    const doc = await cleanProof(w.me);
    const founder: Principal = {
      ...w.me,
      orgKind: 'staff',
      partyId: null,
      roles: ['founder'],
      grants: new Map<Permission, Scope>([
        ['portal.invoice.read', 'all'],
        ['portal.payment.submit', 'all'],
      ]),
    };

    const submit = await refusal(submitAs(founder, bodyOf(doc)));
    const list = await refusal(listAs(founder));

    expect(submit).toMatch(/^403 .*"code":"forbidden"/);
    expect(list).toMatch(/^403 .*"code":"forbidden"/);
    expect(await paymentRows(w.scope.tenantId)).toHaveLength(0);
  });

  it('refuses a customer acting in a non-default entity with 403, and writes nothing', async () => {
    const w = await newWorld();
    const doc = await cleanProof(w.me);
    const elsewhere: Principal = { ...w.me, organizationId: w.entityB };

    const refused = await refusal(submitAs(elsewhere, bodyOf(doc)));

    expect(refused).toMatch(/^403 .*"code":"forbidden"/);
    expect(await paymentRows(w.scope.tenantId)).toHaveLength(0);
  });
});

describe('GET /v1/portal/kyb-status', () => {
  const statusAs = (p: Principal) => asCaller(p, () => kyb.status());

  it('reports verified only for an approved KYB case, and false for missing or pending cases', async () => {
    const approved = await newWorld();
    const draft = await newWorld('draft');
    const none = await newWorld(null);

    expect(await statusAs(approved.me)).toEqual({ verified: true });
    expect(await statusAs(draft.me)).toEqual({ verified: false });
    expect(await statusAs(none.me)).toEqual({ verified: false });
  });

  it('refuses a vendor or staff caller with 403', async () => {
    const w = await newWorld();
    const vendor: Principal = { ...w.me, orgKind: 'vendor', roles: ['vendor_user'] };
    const staff: Principal = { ...w.me, orgKind: 'staff', partyId: null, roles: ['founder'] };

    expect(await refusal(statusAs(vendor))).toMatch(/^403 /);
    expect(await refusal(statusAs(staff))).toMatch(/^403 /);
  });
});

describe('GET /v1/portal/payments', () => {
  it("lists only the caller's payments, newest first, as the nine-field whitelist", async () => {
    const w = await newWorld();
    const mine1 = await submitAs(w.me, bodyOf(await cleanProof(w.me), { amount: '600.00' }));
    const theirs = await submitAs(
      w.stranger,
      bodyOf(await cleanProof(w.stranger), { amount: '999.00' }),
    );
    // A payment staff recorded for the caller, and one of the stranger's.
    const staffMine = await seedStaffPayment(w, w.party, await cleanProof(w.me), '750.00');
    await seedStaffPayment(w, w.strangerParty, await cleanProof(w.stranger), '888.00');
    // A rejection whose reason is not shared: the portal item carries no reason (C18 shares it only when stamped).
    await withTx(db, w.scope, seedActor, (tx) =>
      tx.execute(sql`
        UPDATE app.payments SET status = 'rejected', rejection_reason = 'Blurry slip, resend'
         WHERE id = ${mine1.id}`),
    );

    const mine = await listAs(w.me);
    const others = await listAs(w.stranger);

    expect(mine.map((p) => p.id)).toEqual([staffMine.id, mine1.id]);
    expect(mine.map((p) => p.amount)).toEqual(['750.00', '600.00']);
    expect(mine.map((p) => p.status)).toEqual(['submitted', 'rejected']);
    for (const item of mine) {
      expect(Object.keys(item).sort()).toEqual(WHITELIST);
      expect(PortalPaymentListItemSchema.safeParse(item).success).toBe(true);
    }
    const wire = JSON.stringify(mine);
    expect(wire).not.toContain('Blurry');
    expect(wire).not.toContain(w.me.userId);
    expect(wire).not.toContain('portal');
    expect(mine.some((p) => p.id === theirs.id)).toBe(false);
    expect(others.map((p) => p.amount)).toEqual(['888.00', '999.00']);
  });

  it('is empty for a customer with no payments, and for the owner acting in a non-default entity', async () => {
    const w = await newWorld();
    await submitAs(w.me, bodyOf(await cleanProof(w.me)));
    const elsewhere: Principal = { ...w.me, organizationId: w.entityB };

    expect(await listAs(w.stranger)).toEqual([]);
    expect(await listAs(elsewhere)).toEqual([]);
    expect(await listAs(w.me)).toHaveLength(1);
  });

  it("never shows a payment of another tenant's party", async () => {
    const w = await newWorld();
    const other = await newWorld();
    await submitAs(other.me, bodyOf(await cleanProof(other.me)));
    const sameParty: Principal = { ...w.me, partyId: other.party };

    expect(await listAs(sameParty)).toEqual([]);
  });

  it("pages the caller's payments with the total in X-Total-Count", async () => {
    const w = await newWorld();
    const first = await submitAs(w.me, bodyOf(await cleanProof(w.me), { amount: '100.00' }));
    const second = await submitAs(w.me, bodyOf(await cleanProof(w.me), { amount: '200.00' }));
    const third = await submitAs(w.me, bodyOf(await cleanProof(w.me), { amount: '300.00' }));
    const res = { setHeader: vi.fn() };
    const page1 = await asCaller(w.me, async () =>
      payments.list({ limit: '2' }, res as unknown as Response),
    );
    expect(page1.map((p) => p.id)).toEqual([third.id, second.id]);
    expect(res.setHeader).toHaveBeenCalledWith('X-Total-Count', '3');
    const page2 = await listAs(w.me, { page: '2', limit: '2' });
    expect(page2.map((p) => p.id)).toEqual([first.id]);
    expect(await refusal(listAs(w.me, { offset: '0' }))).toMatch(/^400 /);
  });
});

describe('payment decision notices (C18)', () => {
  beforeEach(() => {
    paymentNotify.notifyUser.mockClear();
    paymentNotify.notifyEmail.mockClear();
    paymentNotify.nudge.mockClear();
  });

  it('with the switch off, a rejection sends no customer notice and shows no reason', async () => {
    const w = await newWorld();
    const { id } = await submitAs(w.me, bodyOf(await cleanProof(w.me)));
    await rejectAs(w, id, 'Slip unreadable');
    expect(paymentNotify.notifyEmail).not.toHaveBeenCalled();
    expect(await sharedOf(id)).toBe(false);
    const [item] = await listAs(w.me);
    expect(item?.rejectionReason).toBeNull();
    expect(await auditActionsOf(id)).not.toContain('payment.rejection_notified');
  });

  it('with the switch on, a rejection emails the reason and the portal shows it', async () => {
    const w = await newWorld();
    await switchNotices(w, true);
    const { id } = await submitAs(w.me, bodyOf(await cleanProof(w.me)));
    await rejectAs(w, id, 'Slip unreadable');
    expect(paymentNotify.notifyEmail).toHaveBeenCalledTimes(1);
    expect(paymentNotify.notifyEmail).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        toEmail: await emailOf(w.me.userId),
        template: 'payment.rejected',
        data: expect.objectContaining({
          reason: 'Slip unreadable',
          linkPath: '/payments/',
        }) as unknown,
        dedupeKey: `payment.rejected.email:${id}`,
      }),
    );
    const [item] = await listAs(w.me);
    expect(item?.rejectionReason).toBe('Slip unreadable');
    expect(
      (await auditActionsOf(id)).filter((a) => a === 'payment.rejection_notified'),
    ).toHaveLength(1);
  });

  it('a rejection recorded before the switch went on shows no reason after it is on', async () => {
    const w = await newWorld();
    const { id } = await submitAs(w.me, bodyOf(await cleanProof(w.me)));
    await rejectAs(w, id, 'Slip unreadable');
    await switchNotices(w, true);
    const list = await listAs(w.me);
    expect(list[0]?.rejectionReason).toBeNull();
    expect(JSON.stringify(list)).not.toContain('Slip unreadable');
  });

  it('a notice sent again for a rejection recorded before the switch carries no reason', async () => {
    const w = await newWorld();
    const { id } = await submitAs(w.me, bodyOf(await cleanProof(w.me)));
    await rejectAs(w, id, 'Slip unreadable');
    await switchNotices(w, true);
    const result = await withTx(db, w.scope, seedActor, (tx) =>
      notifyPaymentDecision(tx, w.scope, paymentNotify as unknown as NotifyService, {
        paymentId: id,
        decision: 'rejected',
      }),
    );
    expect(result).toEqual({ reasonShared: false });
    expect(paymentNotify.notifyEmail).not.toHaveBeenCalled();
  });

  it('a notice sent again for a rejection recorded after the switch carries the reason', async () => {
    const w = await newWorld();
    await switchNotices(w, true);
    const { id } = await submitAs(w.me, bodyOf(await cleanProof(w.me)));
    await rejectAs(w, id, 'Slip unreadable');
    paymentNotify.notifyEmail.mockClear();
    const result = await withTx(db, w.scope, seedActor, (tx) =>
      notifyPaymentDecision(tx, w.scope, paymentNotify as unknown as NotifyService, {
        paymentId: id,
        decision: 'rejected',
      }),
    );
    expect(result).toEqual({ reasonShared: true });
    expect(paymentNotify.notifyEmail).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'Slip unreadable' }) as unknown,
        dedupeKey: `payment.rejected.email:${id}`,
      }),
    );
    const [item] = await listAs(w.me);
    expect(item?.rejectionReason).toBe('Slip unreadable');
  });

  it('with the switch on, a verified portal payment emails payment.received; off, nothing', async () => {
    const w = await newWorld();
    const off = await submitAs(w.me, bodyOf(await cleanProof(w.me)));
    await verifyAs(w, off.id);
    expect(paymentNotify.notifyEmail).not.toHaveBeenCalled();
    await switchNotices(w, true);
    const on = await submitAs(w.me, bodyOf(await cleanProof(w.me), { bankReference: 'TXN-1002' }));
    await verifyAs(w, on.id);
    expect(paymentNotify.notifyEmail).toHaveBeenCalledTimes(1);
    const [, input] = paymentNotify.notifyEmail.mock.calls[0] as [
      unknown,
      { template: string; data: Record<string, string>; dedupeKey: string },
    ];
    expect(input.template).toBe('payment.received');
    expect(input.data).not.toHaveProperty('reason');
    expect(input.dedupeKey).toBe(`payment.received.email:${on.id}`);
    expect(await auditActionsOf(on.id)).toContain('payment.received_notified');
  });

  it('a staff-recorded payment tells its staff submitter in the app, never by customer email', async () => {
    const w = await newWorld();
    const staffPayment = await seedStaffPayment(w, w.party, await cleanProof(w.me), '750.00');
    await switchNotices(w, true);
    await rejectAs(w, staffPayment.id, 'Cheque bounced');
    expect(paymentNotify.notifyUser).toHaveBeenCalledTimes(1);
    expect(paymentNotify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: staffPayment.submittedBy,
        title: `Payment ${'CHQ-77'} was rejected`,
        link: `/payments/${staffPayment.id}`,
        dedupeKey: `payment.rejected:${staffPayment.id}`,
      }),
    );
    expect(paymentNotify.notifyEmail).not.toHaveBeenCalled();
  });

  it('replaying the reject with the same Idempotency-Key sends nothing more', async () => {
    const w = await newWorld();
    await switchNotices(w, true);
    const { id } = await submitAs(w.me, bodyOf(await cleanProof(w.me)));
    const key = randomUUID();
    const version = await versionOf(id);
    const body = { expectedVersion: version, reason: 'Slip unreadable' };
    await staffPayments.reject(w.scope, staffActor(w), id, body, key);
    await staffPayments.reject(w.scope, staffActor(w), id, body, key);
    expect(paymentNotify.notifyEmail).toHaveBeenCalledTimes(1);
  });
});
