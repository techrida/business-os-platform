import { randomUUID } from 'node:crypto';

import {
  createDb,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  documents,
  documentVersions,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Db } from '../../../platform/db/db.module';
import { type Actor, type TxScope, systemActor, withTx } from '../../../platform/db/tx';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import type { SettingsService } from '../../../platform/settings/settings.service';
import { LedgerService } from '../../ledger/ledger.service';
import { PAYMENT_INTAKE_OWNER_TYPE } from '../../payments/payment-owner.policy';
import { PaymentsService } from '../../payments/payments.service';
import { AllocationsService } from '../allocations.service';

export interface ReceivablesWorld {
  scope: TxScope;
  customer: string;
  otherCustomer: string;
  recorder: Actor;
  verifier: Actor;
}

export function userActor(id: string): Actor {
  return { kind: 'user', id, correlationId: `test-${randomUUID()}` };
}

export function createReceivablesHarness(now: Date) {
  let testDb: TestDatabase;
  let appPool!: DbHandle['pool'];
  let db!: Db;
  let payments!: PaymentsService;
  let allocations!: AllocationsService;
  let audit!: AuditService;
  let authz!: AuthzService;
  const ledger = new LedgerService();
  const system = systemActor('receivables-test');
  let nextSeq = 1;

  async function setup() {
    testDb = await createTestDatabase();
    const handle = createDb(testDb.appNoRlsUrl, { max: 14 });
    appPool = handle.pool;
    appPool.on('error', () => undefined);
    db = handle.db as unknown as Db;
    const settings = { get: () => Promise.resolve(7) } as unknown as SettingsService;
    authz = { assert: () => undefined } as unknown as AuthzService;
    audit = new AuditService(db);
    const notifyStub = {
      notifyUser: () => Promise.resolve(),
      notifyEmail: () => Promise.resolve(),
      nudge: () => Promise.resolve(),
    } as unknown as NotifyService;
    payments = new PaymentsService(
      db,
      authz,
      new MoneyService(db, settings),
      new NumberingService(),
      audit,
      ledger,
      notifyStub,
      () => now,
    );
    allocations = new AllocationsService(db, authz, audit, ledger);
  }

  async function teardown() {
    await appPool?.end();
    await testDb?.drop();
  }

  async function newWorld(): Promise<ReceivablesWorld> {
    const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
    const customer = await createParty(appPool, { tenantId, kind: 'customer' });
    const otherCustomer = await createParty(appPool, { tenantId, kind: 'customer' });
    const recorder = await createStaffUser(appPool, { tenantId, organizationId, idpOrgId });
    const verifier = await createStaffUser(appPool, { tenantId, organizationId, idpOrgId });
    const address = { line: 'Durbar Marg 1', city: 'Kathmandu' };
    for (const partyId of [customer.partyId, otherCustomer.partyId]) {
      await withTx(db, { tenantId, organizationId }, system, async (tx) => {
        await tx.execute(
          sql`UPDATE app.parties SET legal_name = 'Acme Pvt. Ltd.',
                address_line = ${address.line}, address_city = ${address.city}
              WHERE tenant_id = ${tenantId} AND id = ${partyId}`,
        );
        await tx.execute(
          sql`INSERT INTO app.customers (id, tenant_id) VALUES (${partyId}, ${tenantId})`,
        );
      });
    }
    return {
      scope: { tenantId, organizationId },
      customer: customer.partyId,
      otherCustomer: otherCustomer.partyId,
      recorder: userActor(recorder.userId),
      verifier: userActor(verifier.userId),
    };
  }

  async function otherEntity(w: ReceivablesWorld): Promise<TxScope> {
    const id = randomUUID();
    const other: TxScope = { tenantId: w.scope.tenantId, organizationId: id };
    await withTx(db, other, system, (tx) =>
      tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
            VALUES (${id}, ${w.scope.tenantId}, ${id}, ${`X${id.slice(0, 6)}`}, 'Other', 'Other', false)`,
      ),
    );
    return other;
  }

  async function issuedInvoice(
    scope: TxScope,
    customer: string,
    total: string,
    kind: 'tax_invoice' | 'proforma' | 'debit_note' = 'tax_invoice',
    original?: string,
  ): Promise<string> {
    return withTx(db, scope, system, async (tx) => {
      const inserted = await tx.execute<{ id: string }>(
        sql`INSERT INTO app.invoices
              (tenant_id, organization_id, kind, customer_party_id, original_invoice_id, manual_reason, note_reason,
               currency, subtotal, discount_amount, taxable_vat_amount, tax_amount, total)
            VALUES (${scope.tenantId}, ${scope.organizationId}, ${kind}, ${customer}, ${original ?? null},
                    ${kind === 'tax_invoice' ? 'One-off sale' : null},
                    ${kind === 'debit_note' ? 'Price correction' : null},
                    'NPR', ${total}, 0, ${total}, 0, ${total})
            RETURNING id`,
      );
      const id = inserted.rows[0]?.id;
      if (id === undefined) throw new Error('invoice insert returned no row');
      const seq = nextSeq++;
      const prefix = kind === 'proforma' ? 'PI' : kind === 'debit_note' ? 'DN' : 'INV';
      await tx.execute(
        sql`UPDATE app.invoices
               SET status = 'issued', number = ${`${prefix}-2083/84-${String(seq).padStart(5, '0')}`}, seq = ${seq},
                   fiscal_year = '2083/84', issue_date = '2026-11-01', issue_date_bs = '2083-07-15',
                   due_date = '2026-12-01', fx_rate = 1, amount_npr = total,
                   seller_snapshot = '{"name": "Techrida Pvt. Ltd."}', buyer_snapshot = '{"name": "Acme"}',
                   content_hash = decode(repeat('ab', 32), 'hex'), issued_at = now()
             WHERE id = ${id}`,
      );
      if (kind !== 'proforma') {
        await ledger.openItem(tx, scope, system, {
          side: 'receivable',
          direction: 'debit',
          partyId: customer,
          sourceType: kind,
          sourceId: id,
          currency: 'NPR',
          amount: total,
          amountNpr: total,
          fxRate: '1',
          accountingDate: '2026-11-01',
          documentDate: '2026-11-01',
          dueDate: '2026-12-01',
        });
      }
      return id;
    });
  }

  async function proof(w: ReceivablesWorld, customerId: string): Promise<string> {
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
        status: 'clean',
        uploadedBy: w.recorder.id,
      });
    });
    return documentId;
  }

  async function submitted(
    w: ReceivablesWorld,
    amount: string,
    customerId = w.customer,
  ): Promise<string> {
    const p = await payments.submit(
      w.scope,
      w.recorder,
      {
        customerId,
        currency: 'NPR',
        amount,
        tdsWithheld: '0.00',
        method: 'bank_transfer',
        receivedOn: '2026-11-08',
        proofDocumentIds: [await proof(w, customerId)],
        intendedInvoiceIds: [],
      },
      'staff',
      randomUUID(),
    );
    return p.id;
  }

  async function verified(
    w: ReceivablesWorld,
    amount: string,
    customerId = w.customer,
  ): Promise<string> {
    const id = await submitted(w, amount, customerId);
    await payments.verify(w.scope, w.verifier, id, { expectedVersion: 1 }, randomUUID());
    return id;
  }

  function allocate(
    w: ReceivablesWorld,
    paymentId: string,
    lines: { invoiceId: string; amount: string }[],
    key = randomUUID(),
  ) {
    return allocations.allocate(w.scope, w.verifier, paymentId, { lines }, key);
  }

  return {
    setup,
    teardown,
    get testDb() {
      return testDb;
    },
    get db() {
      return db;
    },
    get appPool() {
      return appPool;
    },
    get payments() {
      return payments;
    },
    get allocations() {
      return allocations;
    },
    get audit() {
      return audit;
    },
    get authz() {
      return authz;
    },
    ledger,
    system,
    newWorld,
    otherEntity,
    issuedInvoice,
    proof,
    submitted,
    verified,
    allocate,
  };
}
