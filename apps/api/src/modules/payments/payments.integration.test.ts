// Integration test of PaymentsService on a real postgres:16-alpine (Testcontainers, needs Docker in WSL).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payments/payments.integration.test.ts
//
// Real: every migration as bos_owner, every query as bos_app (payments_guard, the payment CHECKs, the ledger
// triggers and the open_item_balances view), withTx, withIdempotency, NumberingService, MoneyService, AuditService
// and LedgerService. Stubbed: the request principal (authz.assert passes; route permissions are the controller's
// @Can) and the fx.max_rate_age_days setting (7, its default).
import { randomUUID } from 'node:crypto';

import {
  AllocationDtoSchema,
  DEFAULT_ROLE_PERMISSIONS,
  PaymentDtoSchema,
  PaymentListItemSchema,
  type Permission,
  RejectPaymentBodySchema,
  type Scope,
  type SubmitPaymentBody,
} from '@bos/contracts';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  documents,
  documentVersions,
  fiscalPeriods,
  fiscalYears,
  fxRates,
  glBooks,
  openItems,
  postingEvents,
} from '@bos/db';
import { bsPeriodsOf, bsYearRange } from '@bos/locale';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/can';
import type { AuthzService } from '../../platform/authz/authz.service';
import { type Db } from '../../platform/db/db.module';
import { type Actor, type TxScope, systemActor, withTx } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import type { SettingsService } from '../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { LedgerService } from '../ledger/ledger.service';
import { PAYMENT_INTAKE_OWNER_TYPE } from './payment-owner.policy';
import { PaymentsService, reversalSourceId } from './payments.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-09T06:00:00Z');

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let service: PaymentsService;
const ledger = new LedgerService();
const system = systemActor('payments-test');

function userActor(id: string): Actor {
  return { kind: 'user', id, correlationId: `test-${randomUUID()}` };
}

interface World {
  scope: TxScope;
  customer: string;
  otherCustomer: string;
  recorder: Actor;
  verifier: Actor;
}

async function newWorld(): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const customer = await createParty(appPool, { tenantId, kind: 'customer' });
  const otherCustomer = await createParty(appPool, { tenantId, kind: 'customer' });
  const recorder = await createStaffUser(appPool, { tenantId, organizationId, idpOrgId });
  const verifier = await createStaffUser(appPool, { tenantId, organizationId, idpOrgId });
  return {
    scope: { tenantId, organizationId },
    customer: customer.partyId,
    otherCustomer: otherCustomer.partyId,
    recorder: userActor(recorder.userId),
    verifier: userActor(verifier.userId),
  };
}

/** A proof uploaded for `customerId` before the payment exists, with one version of `status`. */
async function proof(
  w: World,
  customerId = w.customer,
  status: 'clean' | 'quarantined' = 'clean',
): Promise<string> {
  const documentId = randomUUID();
  const versionId = randomUUID();
  await withTx(db, w.scope, w.recorder, async (tx) => {
    await tx.insert(documents).values({
      id: documentId,
      tenantId: w.scope.tenantId,
      organizationId: w.scope.organizationId,
      ownerType: PAYMENT_INTAKE_OWNER_TYPE,
      ownerId: customerId,
      createdBy: w.recorder.id,
    });
    await tx.insert(documentVersions).values({
      id: versionId,
      tenantId: w.scope.tenantId,
      organizationId: w.scope.organizationId,
      documentId,
      version: 1,
      filename: 'slip.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 1000,
      storageKey: `${w.scope.tenantId}/${versionId}`,
      status,
      uploadedBy: w.recorder.id,
    });
  });
  return documentId;
}

async function submit(w: World, over: Partial<SubmitPaymentBody> = {}) {
  const body: SubmitPaymentBody = {
    customerId: w.customer,
    currency: 'NPR',
    amount: '600.00',
    tdsWithheld: '0.00',
    method: 'bank_transfer',
    receivedOn: '2026-11-08',
    proofDocumentIds: over.proofDocumentIds ?? [await proof(w)],
    intendedInvoiceIds: [],
    ...over,
  };
  return service.submit(w.scope, w.recorder, body, 'staff', randomUUID());
}

/** An issued-invoice debit item of `amount` NPR (U6 writes these; seeded through LedgerService here). */
async function invoiceItem(w: World, amount: string): Promise<string> {
  return withTx(db, w.scope, system, async (tx) => {
    const { item } = await ledger.openItem(tx, w.scope, system, {
      side: 'receivable',
      direction: 'debit',
      partyId: w.customer,
      sourceType: 'tax_invoice',
      sourceId: randomUUID(),
      currency: 'NPR',
      amount,
      amountNpr: amount,
      fxRate: '1',
      accountingDate: '2026-11-01',
      documentDate: '2026-11-01',
    });
    return item.id;
  });
}

async function openAmount(w: World, itemId: string): Promise<string | undefined> {
  return withTx(db, w.scope, system, async (tx) =>
    (await ledger.openAmounts(tx, w.scope, [itemId])).get(itemId),
  );
}

async function itemsOf(w: World, sourceId: string) {
  return db
    .select()
    .from(openItems)
    .where(and(eq(openItems.tenantId, w.scope.tenantId), eq(openItems.sourceId, sourceId)));
}

async function eventsOf(
  w: World,
  sourceId: string,
  event: 'payment_verified' | 'payment_reversed',
) {
  return db
    .select()
    .from(postingEvents)
    .where(
      and(
        eq(postingEvents.tenantId, w.scope.tenantId),
        eq(postingEvents.sourceId, sourceId),
        eq(postingEvents.event, event),
      ),
    );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin.end();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 12 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  const settings = { get: () => Promise.resolve(7) } as unknown as SettingsService;
  const authz = { assert: () => undefined } as unknown as AuthzService;
  const notifyStub = {
    notifyUser: () => Promise.resolve(),
    notifyEmail: () => Promise.resolve(),
    nudge: () => Promise.resolve(),
  } as unknown as NotifyService;
  service = new PaymentsService(
    db,
    authz,
    new MoneyService(db, settings),
    new NumberingService(),
    new AuditService(db),
    ledger,
    notifyStub,
    () => NOW,
  );
}, 180_000);

/** The audit events of `action` on `entityId`, read as bos_owner (bos_app may not read the audit schema). */
async function auditOf(w: World, entityId: string, action: string): Promise<{ meta: unknown }[]> {
  const owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  try {
    const { rows } = await owner.query<{ meta: unknown }>(
      'SELECT meta FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = $3',
      [w.scope.tenantId, entityId, action],
    );
    return rows;
  } finally {
    await owner.end();
  }
}

/** A second legal entity of `w`'s tenant, as a scope. */
async function otherEntityOf(w: World): Promise<TxScope> {
  const otherEntity = randomUUID();
  const other: TxScope = { tenantId: w.scope.tenantId, organizationId: otherEntity };
  await withTx(db, other, system, (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
          VALUES (${otherEntity}, ${w.scope.tenantId}, ${otherEntity}, ${`X${otherEntity.slice(0, 6)}`}, 'Other', 'Other', false)`,
    ),
  );
  return other;
}

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('submit', () => {
  it('records a submitted payment with its proofs, no number and nothing on the ledger', async () => {
    const w = await newWorld();
    const doc = await proof(w);
    const p = await submit(w, { proofDocumentIds: [doc], tdsWithheld: '0.00' });
    expect(PaymentDtoSchema.parse(p)).toMatchObject({
      status: 'submitted',
      number: null,
      npr: null,
      submittedBy: w.recorder.id,
      submittedVia: 'staff',
      proofDocumentIds: [doc],
      unallocatedAmount: '0.00',
    });
    expect(await itemsOf(w, p.id)).toHaveLength(0);
  });

  it('refuses another customer’s proof and a proof already used (422 invalid_proof)', async () => {
    const w = await newWorld();
    const foreign = await proof(w, w.otherCustomer);
    await expect(submit(w, { proofDocumentIds: [foreign] })).rejects.toMatchObject({
      response: { code: 'invalid_proof' },
    });
    const doc = await proof(w);
    await submit(w, { proofDocumentIds: [doc] });
    await expect(submit(w, { proofDocumentIds: [doc] })).rejects.toMatchObject({
      response: { code: 'invalid_proof' },
    });
  });
});

describe('a bank reference already on file (TR-Q12d)', () => {
  const REUSED = 'payment.submitted_with_reused_reference';

  it('lists the earlier payments with the same reference, whatever the case and spaces', async () => {
    const w = await newWorld();
    const first = await submit(w, { bankReference: 'NIC  77812', receivedOn: '2026-11-01' });
    const second = await submit(w, {
      bankReference: ' nic 77812 ',
      customerId: w.otherCustomer,
      proofDocumentIds: [await proof(w, w.otherCustomer)],
      amount: '250.50',
      receivedOn: '2026-11-05',
    });
    await submit(w, { bankReference: 'NIC-77812' });
    await submit(w, {});

    const { matches } = await service.referenceMatches(w.scope, { bankReference: 'Nic 77812' });
    expect(matches.map((m) => m.id)).toEqual([second.id, first.id]);
    const { customerName, ...rest } = matches[0] ?? { customerName: null };
    expect(customerName).toMatch(/\S/);
    expect(rest).toEqual({
      id: second.id,
      number: null,
      receivedOn: '2026-11-05',
      amount: '250.50',
      currency: 'NPR',
      status: 'submitted',
    });
    expect(
      (await service.referenceMatches(w.scope, { bankReference: 'EBL-0001' })).matches,
    ).toEqual([]);
  });

  it('does not warn about an earlier payment that was rejected', async () => {
    const w = await newWorld();
    const first = await submit(w, { bankReference: 'NIC 99001' });
    await service.reject(
      w.scope,
      w.verifier,
      first.id,
      { expectedVersion: 1, reason: 'Slip is for another account' },
      randomUUID(),
    );
    const live = await submit(w, { bankReference: 'nic 99001' });
    const { matches } = await service.referenceMatches(w.scope, { bankReference: 'NIC 99001' });
    expect(matches.map((m) => m.id)).toEqual([live.id]);
  });

  it('still records the payment, and the audit trail names the earlier payments with that reference', async () => {
    const w = await newWorld();
    const first = await submit(w, { bankReference: 'NIC  77812' });
    expect(await auditOf(w, first.id, REUSED)).toEqual([]);

    const second = await submit(w, { bankReference: ' nic 77812 ' });
    expect(second.status).toBe('submitted');
    expect(second.bankReference).toBe(' nic 77812 ');
    const rows = await auditOf(w, second.id, REUSED);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.meta).toEqual({ sameReferencePaymentIds: [first.id] });

    const third = await submit(w, { bankReference: 'NIC-77812' });
    expect(await auditOf(w, third.id, REUSED)).toEqual([]);
  });

  it('lists only the acting entity’s payments, while the audit trail looks across the tenant', async () => {
    const w = await newWorld();
    const first = await submit(w, { bankReference: 'EBL 4410' });
    const other = await otherEntityOf(w);
    const ow: World = { ...w, scope: other };
    expect((await service.referenceMatches(other, { bankReference: 'ebl 4410' })).matches).toEqual(
      [],
    );
    const second = await submit(ow, { bankReference: 'ebl 4410' });
    expect((await auditOf(w, second.id, REUSED))[0]?.meta).toEqual({
      sameReferencePaymentIds: [first.id],
    });
  });
});

describe('verify', () => {
  it('refuses the submitter with 403 self_verification and changes nothing', async () => {
    const w = await newWorld();
    const p = await submit(w);
    await expect(
      service.verify(w.scope, w.recorder, p.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject({ status: 403, response: { code: 'self_verification' } });
    expect((await service.get(w.scope, p.id)).status).toBe('submitted');
    expect(await itemsOf(w, p.id)).toHaveLength(0);
  });

  it('the database refuses a verifier equal to the submitter too (payments_verifier_check)', async () => {
    const w = await newWorld();
    const p = await submit(w);
    await expect(
      withTx(db, w.scope, system, (tx) =>
        tx.execute(
          sql`UPDATE app.payments
              SET status = 'verified', verified_by = submitted_by, verified_at = now(),
                  fx_rate = 1, fx_source = 'NPR', fx_date = '2026-11-09',
                  amount_npr = amount, tds_npr = tds_withheld,
                  number = 'RCPT-2083/84-99999', seq = 99999, fiscal_year = '2083/84'
            WHERE id = ${p.id}`,
        ),
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'payments_verifier_check' } });
  });

  it('opens exactly one credit item for amount + tds and one event; a replay returns the same answer', async () => {
    const w = await newWorld();
    const p = await submit(w, {
      amount: '600.00',
      tdsWithheld: '15.00',
      withholdingCode: undefined,
    });
    const key = randomUUID();
    const first = await service.verify(w.scope, w.verifier, p.id, { expectedVersion: 1 }, key);
    const replay = await service.verify(w.scope, w.verifier, p.id, { expectedVersion: 1 }, key);
    expect(replay).toEqual(first);
    expect(PaymentDtoSchema.parse(first)).toMatchObject({
      status: 'verified',
      verifiedBy: w.verifier.id,
      settles: '615.00',
      unallocatedAmount: '615.00',
      npr: { amountNpr: '600.00', rate: '1' },
    });
    expect(first.number).toMatch(/^RCPT-\d{4}\/\d{2}-00001$/);
    const items = await itemsOf(w, p.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      direction: 'credit',
      amount: '615.00',
      sourceType: 'payment',
    });
    expect(await eventsOf(w, p.id, 'payment_verified')).toHaveLength(1);
  });

  it('parallel verifies with different keys give one number, one item and one event', async () => {
    const w = await newWorld();
    const p = await submit(w);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        service.verify(w.scope, w.verifier, p.id, { expectedVersion: 1 }, randomUUID()),
      ),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ status: 409 });
    }
    expect(await itemsOf(w, p.id)).toHaveLength(1);
    expect(await eventsOf(w, p.id, 'payment_verified')).toHaveLength(1);
  });

  it('leaves the invoice unpaid: verifying allocates nothing', async () => {
    const w = await newWorld();
    const invoice = await invoiceItem(w, '1000.00');
    const p = await submit(w);
    await service.verify(w.scope, w.verifier, p.id, { expectedVersion: 1 }, randomUUID());
    expect(await openAmount(w, invoice)).toBe('1000.00');
    expect(await service.allocations(w.scope, p.id)).toEqual([]);
  });

  it('refuses a USD rate older than 7 days with 409 fx_rate_stale', async () => {
    const w = await newWorld();
    await withTx(db, w.scope, w.recorder, (tx) =>
      tx.insert(fxRates).values({
        tenantId: w.scope.tenantId,
        currency: 'USD',
        rateNpr: '133.500000',
        source: 'manual',
        rateDate: '2026-11-01',
      }),
    );
    const p = await submit(w, { currency: 'USD', amount: '10.00' });
    await expect(
      service.verify(w.scope, w.verifier, p.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'fx_rate_stale' } });
    expect(await itemsOf(w, p.id)).toHaveLength(0);
  });

  it('refuses a proof that has not passed the scan (409 proof_not_clean)', async () => {
    const w = await newWorld();
    const p = await submit(w);
    // A clean version is frozen, so the bad file arrives as a newer version that the scan found infected.
    const versionId = randomUUID();
    await withTx(db, w.scope, w.recorder, (tx) =>
      tx.insert(documentVersions).values({
        id: versionId,
        tenantId: w.scope.tenantId,
        organizationId: w.scope.organizationId,
        documentId: p.proofDocumentIds[0] ?? '',
        version: 2,
        filename: 'slip-2.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1000,
        storageKey: `${w.scope.tenantId}/${versionId}`,
        status: 'infected',
        uploadedBy: w.recorder.id,
      }),
    );
    await expect(
      service.verify(w.scope, w.verifier, p.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'proof_not_clean' } });
  });
});

/** A finance user of `w`'s entity as the request principal, with the finance role defaults minus `without`. */
function financePrincipal(w: World, userId: string, without: Permission[] = []): Principal {
  const grants = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.finance)) as Map<
    Permission,
    Scope
  >;
  for (const permission of without) grants.delete(permission);
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    tenantId: w.scope.tenantId,
    organizationId: w.scope.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: randomUUID(),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants,
  };
}

/** Runs `fn` as the HTTP request of `p`, as the tenancy interceptor binds it (so toDto sees a caller). */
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

describe('replayed answers carry the current caller’s can flags', () => {
  it('a retried verify recomputes can for the caller instead of returning the stored flags', async () => {
    const w = await newWorld();
    const p = await submit(w);
    const key = randomUUID();
    const verify = () => service.verify(w.scope, w.verifier, p.id, { expectedVersion: 1 }, key);

    const first = await asCaller(financePrincipal(w, w.verifier.id), verify);
    expect(first.can).toEqual({
      verify: false,
      reject: false,
      reverse: true,
      verifyBlockedBySod: false,
    });

    // The same user retries the same request after payment.verify was taken away.
    const replay = await asCaller(financePrincipal(w, w.verifier.id, ['payment.verify']), verify);
    expect(replay.can).toEqual({
      verify: false,
      reject: false,
      reverse: false,
      verifyBlockedBySod: false,
    });
    const { can: _firstCan, ...firstBody } = first;
    const { can: _replayCan, ...replayBody } = replay;
    expect(replayBody).toEqual(firstBody);

    // No request principal (a system caller): no flags at all, as on a first call.
    const bare = await verify();
    expect(bare).not.toHaveProperty('can');
    expect(bare).toEqual(firstBody);
  });

  it('a retried submit recomputes can for the caller', async () => {
    const w = await newWorld();
    const body: SubmitPaymentBody = {
      customerId: w.customer,
      currency: 'NPR',
      amount: '600.00',
      tdsWithheld: '0.00',
      method: 'bank_transfer',
      receivedOn: '2026-11-08',
      proofDocumentIds: [await proof(w)],
      intendedInvoiceIds: [],
    };
    const key = randomUUID();
    const record = () => service.submit(w.scope, w.recorder, body, 'staff', key);

    const first = await asCaller(financePrincipal(w, w.recorder.id), record);
    expect(first.can).toMatchObject({ reject: true, verifyBlockedBySod: true });

    const replay = await asCaller(financePrincipal(w, w.recorder.id, ['payment.verify']), record);
    expect(replay.id).toBe(first.id);
    expect(replay.can).toEqual({
      verify: false,
      reject: false,
      reverse: false,
      verifyBlockedBySod: false,
    });
  });
});

describe('reject and withdraw', () => {
  it('reject needs a reason', async () => {
    const w = await newWorld();
    const p = await submit(w);
    expect(RejectPaymentBodySchema.safeParse({ expectedVersion: 1, reason: '  ' }).success).toBe(
      false,
    );
    await expect(
      service.reject(w.scope, w.verifier, p.id, { expectedVersion: 1, reason: ' ' }, randomUUID()),
    ).rejects.toMatchObject({ status: 422, response: { code: 'reason_required' } });
    const rejected = await service.reject(
      w.scope,
      w.verifier,
      p.id,
      { expectedVersion: 1, reason: 'Slip is for another account' },
      randomUUID(),
    );
    expect(PaymentDtoSchema.parse(rejected)).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Slip is for another account',
      number: null,
    });
    expect(await itemsOf(w, p.id)).toHaveLength(0);
  });

  it('only the submitter may withdraw, and only while submitted', async () => {
    const w = await newWorld();
    const p = await submit(w);
    await expect(
      service.withdraw(w.scope, w.verifier, p.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject({ status: 403 });
    const withdrawn = await service.withdraw(
      w.scope,
      w.recorder,
      p.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(withdrawn.status).toBe('withdrawn');
    await expect(
      service.verify(w.scope, w.verifier, p.id, { expectedVersion: 2 }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'payment_not_submitted' } });
  });
});

describe('reverseVerified', () => {
  it('reverses the allocations and nets the credit item with an auto-allocated debit item', async () => {
    const w = await newWorld();
    const invoice = await invoiceItem(w, '1000.00');
    const p = await submit(w, { amount: '600.00' });
    const verified = await service.verify(
      w.scope,
      w.verifier,
      p.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    const [credit] = await itemsOf(w, p.id);
    if (credit === undefined) throw new Error('no credit item');
    // U8 allocates; seeded through LedgerService here.
    await withTx(db, w.scope, w.verifier, (tx) =>
      ledger.allocate(tx, w.scope, w.verifier, {
        debitItemId: invoice,
        creditItemId: credit.id,
        amount: '600.00',
        accountingDate: '2026-04-01',
      }),
    );
    expect(await openAmount(w, invoice)).toBe('400.00');

    const key = randomUUID();
    const body = { expectedVersion: verified.version, reason: 'Cheque bounced' };
    const reversed = await service.reverseVerified(w.scope, w.verifier, p.id, body, key);
    const replay = await service.reverseVerified(w.scope, w.verifier, p.id, body, key);
    expect(replay).toEqual(reversed);
    expect(PaymentDtoSchema.parse(reversed)).toMatchObject({
      status: 'reversed',
      number: verified.number,
      unallocatedAmount: '0.00',
    });
    expect(await openAmount(w, invoice)).toBe('1000.00');
    expect(await openAmount(w, credit.id)).toBe('0.00');
    const [debit] = await itemsOf(w, reversalSourceId(p.id));
    expect(debit).toMatchObject({ direction: 'debit', amount: '600.00', sourceType: 'payment' });
    expect(await openAmount(w, debit?.id ?? '')).toBe('0.00');
    expect(await eventsOf(w, p.id, 'payment_reversed')).toHaveLength(1);

    const rows = z.array(AllocationDtoSchema).parse(await service.allocations(w.scope, p.id));
    expect(rows.map((r) => r.amount)).toEqual(['600.00', '-600.00']);
    expect(rows[1]).toMatchObject({ reversesAllocationId: rows[0]?.id, reason: 'Cheque bounced' });
  });

  it('refuses a payment that is not verified', async () => {
    const w = await newWorld();
    const p = await submit(w);
    await expect(
      service.reverseVerified(
        w.scope,
        w.verifier,
        p.id,
        { expectedVersion: 1, reason: 'x' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'payment_not_verified' } });
  });
});

describe('list totals', () => {
  it('count a payment as money received only once it is verified', async () => {
    const w = await newWorld();
    const p = await submit(w);
    expect((await service.list(w.scope)).totals).toEqual([
      { currency: p.currency, amount: '0.00' },
    ]);
    await service.verify(w.scope, w.verifier, p.id, { expectedVersion: 1 }, randomUUID());
    expect((await service.list(w.scope)).totals).toEqual([
      { currency: p.currency, amount: p.amount },
    ]);
  });
});

describe('one legal entity at a time', () => {
  it('answers 404 for a payment of another entity of the same tenant', async () => {
    const w = await newWorld();
    const p = await submit(w);
    const other = await otherEntityOf(w);
    await expect(service.get(other, p.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.allocations(other, p.id)).rejects.toMatchObject({ status: 404 });
    await expect(
      service.verify(other, w.verifier, p.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject({ status: 404 });
    expect(await service.list(other)).toEqual({ rows: [], total: 0, totals: [] });
    // Filters and a search narrow the entity; they never reach another entity's payment.
    expect(
      (await service.list(other, { status: ['submitted'], q: p.number ?? 'RCPT' })).total,
    ).toBe(0);
    expect((await service.summary(other)).total).toBe(0);
    const { rows, total, totals } = await service.list(w.scope);
    const listed = z.array(PaymentListItemSchema).parse(rows);
    expect(listed.map((r) => r.id)).toEqual([p.id]);
    expect(total).toBe(1);
    // The money received per currency (U15b-Q4): a submitted payment is a row but not yet money, so it adds
    // nothing; a filter that matches nothing totals nothing.
    expect(totals).toEqual([{ currency: p.currency, amount: '0.00' }]);
    expect((await service.list(w.scope, { status: ['verified'] })).totals).toEqual([]);
    expect((await service.list(w.scope, { status: ['verified'] })).total).toBe(0);
    expect((await service.list(w.scope, { method: [p.method], status: ['submitted'] })).total).toBe(
      1,
    );
    expect((await service.list(w.scope, { limit: 1, offset: 1 })).rows).toEqual([]);
    const summary = await service.summary(w.scope);
    expect(summary.total).toBe(1);
    expect(summary.byStatus.submitted).toBe(1);
  });
});

describe('closed period (P7 F05)', () => {
  async function closeMonth(w: World, date: string) {
    const range = bsYearRange('2083/84');
    const months = bsPeriodsOf('2083/84');
    await withTx(db, w.scope, system, async (tx) => {
      await tx
        .insert(glBooks)
        .values({ ...w.scope, lateDatePolicy: 'refuse' })
        .onConflictDoUpdate({
          target: [glBooks.tenantId, glBooks.organizationId],
          set: { lateDatePolicy: 'refuse' },
        });
      const [year] = await tx
        .insert(fiscalYears)
        .values({ ...w.scope, label: '2083/84', startDate: range.start, endDate: range.end })
        .returning({ id: fiscalYears.id });
      const closedAt = new Date();
      await tx.insert(fiscalPeriods).values(
        months.map((m) => ({
          ...w.scope,
          fiscalYearId: year!.id,
          periodNo: m.periodNo,
          bsYear: m.bsYear,
          bsMonth: m.bsMonth,
          name: m.name,
          startDate: m.start,
          endDate: m.end,
          ...(m.start <= date && date <= m.end
            ? {
                status: 'hard_closed' as const,
                softClosedAt: closedAt,
                softClosedBy: w.verifier.id,
                hardClosedAt: closedAt,
                hardClosedBy: w.verifier.id,
              }
            : { status: 'open' as const }),
        })),
      );
    });
  }

  it('verify is refused when the received date is in a closed month', async () => {
    const w = await newWorld();
    const p = await submit(w, { receivedOn: '2026-11-08' });
    await closeMonth(w, '2026-11-08');

    await expect(
      service.verify(w.scope, w.verifier, p.id, { expectedVersion: p.version }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'PERIOD_CLOSED' } });
    expect((await service.get(w.scope, p.id)).status).toBe('submitted');
    expect(await itemsOf(w, p.id)).toHaveLength(0);
  });

  it("reverse is refused while today's month is closed", async () => {
    const w = await newWorld();
    const p = await submit(w, { receivedOn: '2026-11-08' });
    const verified = await service.verify(
      w.scope,
      w.verifier,
      p.id,
      { expectedVersion: p.version },
      randomUUID(),
    );
    await closeMonth(w, '2026-11-09');

    await expect(
      service.reverseVerified(
        w.scope,
        w.verifier,
        p.id,
        { expectedVersion: verified.version, reason: 'Bounced' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'PERIOD_CLOSED' } });
    expect((await service.get(w.scope, p.id)).status).toBe('verified');
  });
});
