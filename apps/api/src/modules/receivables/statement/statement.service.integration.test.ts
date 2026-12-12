// Integration test of StatementService on a real postgres:16-alpine (Testcontainers, needs Docker in WSL). Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/receivables/statement/statement.service.integration.test.ts
//
// Real: every migration as bos_owner, every query as bos_app (the ledger triggers and the open_item_balances view),
// withTx, LedgerService, AuditService, SettingsService, and PaymentsService to submit and verify payments. Stubbed:
// the request principal (authz.assert passes), the fx.max_rate_age_days setting, and Gotenberg (a Buffer mock).
import { randomUUID } from 'node:crypto';

import { type Currency, type Permission, type Scope } from '@bos/contracts';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  documents,
  documentVersions,
} from '@bos/db';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import { type Db } from '../../../platform/db/db.module';
import { type Actor, type TxScope, systemActor, withTx } from '../../../platform/db/tx';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import type { SettingsService as SettingsRead } from '../../../platform/settings/settings.service';
import { LedgerService } from '../../ledger/ledger.service';
import { PAYMENT_INTAKE_OWNER_TYPE } from '../../payments/payment-owner.policy';
import { PaymentsService } from '../../payments/payments.service';
import { GotenbergError } from '../../quotations/render/gotenberg.client';
import { AllocationsService } from '../allocations.service';
import type { StatementPdf } from './statement-pdf';
import { StatementService } from './statement.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

/** 11:45 in Kathmandu on 2026-12-05; seeded invoices are issued 2026-11-01 and due 2026-12-01. */
const NOW = new Date('2026-12-05T06:00:00Z');

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let payments: PaymentsService;
let allocations: AllocationsService;
let service: StatementService;
let audit: AuditService;
let htmlToPdf: ReturnType<typeof vi.fn>;
let pdf: StatementPdf;
const ledger = new LedgerService();
const system = systemActor('statement-test');
const authz = { assert: () => undefined } as unknown as AuthzService;
let nextSeq = 1;

interface World {
  scope: TxScope;
  customer: string;
  otherCustomer: string;
  recorder: Actor;
  verifier: Actor;
}

const grants = new Map<Permission, Scope>([['portal.invoice.read', 'own']]);

async function newWorld(): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const customer = await createParty(appPool, { tenantId, kind: 'customer' });
  const otherCustomer = await createParty(appPool, { tenantId, kind: 'customer' });
  const recorder = await createStaffUser(appPool, { tenantId, organizationId, idpOrgId });
  const verifier = await createStaffUser(appPool, { tenantId, organizationId, idpOrgId });
  // invoices.customer_party_id references app.customers (the CRM record behind the party).
  for (const partyId of [customer.partyId, otherCustomer.partyId]) {
    await withTx(db, { tenantId, organizationId }, system, (tx) =>
      tx.execute(
        sql`INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
            VALUES (${partyId}, ${tenantId}, ${`CUS-${partyId.slice(0, 8)}`}, 'Acme Pvt. Ltd.', ${`acme-${partyId}`},
                    'Durbar Marg 1', 'Kathmandu')`,
      ),
    );
  }
  return {
    scope: { tenantId, organizationId },
    customer: customer.partyId,
    otherCustomer: otherCustomer.partyId,
    recorder: { kind: 'user', id: recorder.userId, correlationId: 'test' },
    verifier: { kind: 'user', id: verifier.userId, correlationId: 'test' },
  };
}

/** A second legal entity of the same tenant. */
async function otherEntity(w: World): Promise<TxScope> {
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

/**
 * An issued invoice of `kind` for `customer` with total `total` NPR (no discount, no tax). A tax invoice or debit note
 * also gets its debit open item, as U6's issue writes it.
 */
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
        documentDate: '2026-11-01',
        dueDate: '2026-12-01',
      });
    }
    return id;
  });
}

async function proof(w: World, customerId: string): Promise<string> {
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

async function submitted(w: World, amount: string, customerId = w.customer): Promise<string> {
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

/** A verified NPR payment of `amount`: one credit open item, nothing allocated. */
async function verified(w: World, amount: string, customerId = w.customer): Promise<string> {
  const id = await submitted(w, amount, customerId);
  await payments.verify(w.scope, w.verifier, id, { expectedVersion: 1 }, randomUUID());
  return id;
}

function allocate(
  w: World,
  paymentId: string,
  lines: { invoiceId: string; amount: string }[],
  key = randomUUID(),
) {
  return allocations.allocate(w.scope, w.verifier, paymentId, { lines }, key);
}

/** One receivable open item of the world's customer, written as the ledger writes it. */
async function item(
  w: World,
  input: {
    direction: 'debit' | 'credit';
    sourceType: 'tax_invoice' | 'debit_note' | 'credit_note' | 'payment';
    currency: Currency;
    amount: string;
    documentDate: string;
  },
): Promise<void> {
  await withTx(db, w.scope, system, async (tx) => {
    await ledger.openItem(tx, w.scope, system, {
      side: 'receivable',
      direction: input.direction,
      partyId: w.customer,
      sourceType: input.sourceType,
      sourceId: randomUUID(),
      currency: input.currency,
      amount: input.amount,
      amountNpr: input.amount,
      fxRate: '1',
      fxSource: 'test',
      fxDate: input.documentDate,
      documentDate: input.documentDate,
      dueDate: null,
    });
  });
}

/** The signed sum of the customer's receivable open items in one currency (debits minus credits). */
async function ledgerSum(w: World, currency: Currency): Promise<string> {
  return withTx(db, w.scope, system, async (tx) => {
    const result = await tx.execute<{ total: string }>(
      sql`SELECT COALESCE(sum(CASE WHEN direction = 'debit' THEN amount ELSE -amount END), 0)::numeric(18, 2)::text
                 AS total
            FROM app.open_items
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}
             AND side = 'receivable' AND customer_party_id = ${w.customer} AND currency = ${currency}`,
    );
    return result.rows[0]?.total ?? '';
  });
}

function portal(w: World, partyId: string): Principal {
  return {
    userId: w.recorder.id,
    zitadelUserId: `z-${w.recorder.id}`,
    ...w.scope,
    orgKind: 'customer',
    partyId,
    idpOrgId: 'unused',
    roles: [],
    departmentId: null,
    status: 'active',
    grants,
  };
}

const read = (w: World, from: string, to: string) =>
  withTx(db, w.scope, system, (tx) =>
    service.read(tx, w.scope, { customerPartyId: w.customer, from, to }),
  );

const q = { from: '2026-10-01', to: '2026-12-31' };

async function switchOn(w: World, scope: TxScope = w.scope): Promise<void> {
  await withTx(db, scope, system, (tx) =>
    new SettingsService(db).set(tx, 'outbound.customer_statement', true),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 14 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  const settings = { get: () => Promise.resolve(7) } as unknown as SettingsRead;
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
    () => NOW,
  );
  allocations = new AllocationsService(db, authz, audit, ledger);
  htmlToPdf = vi.fn((html: string) => Promise.resolve(Buffer.from(`%PDF-1.4\n${html.length}`)));
  pdf = { htmlToPdf: htmlToPdf as unknown as StatementPdf['htmlToPdf'] };
  service = new StatementService(db, authz, audit, pdf, () => NOW);
}, 180_000);

beforeEach(() => {
  htmlToPdf.mockClear();
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('statement of account', () => {
  it('the closing balance equals the customer ledger', async () => {
    const w = await newWorld();
    const invoice = await issuedInvoice(w.scope, w.customer, '1000.00');
    await issuedInvoice(w.scope, w.customer, '500.00', 'debit_note', invoice);
    const payment = await verified(w, '600.00');
    await allocate(w, payment, [{ invoiceId: invoice, amount: '600.00' }]);

    const data = await read(w, '2026-10-01', '2026-12-31');
    const npr = data.sections.find((section) => section.currency === 'NPR');
    expect(npr?.closing).toBe(await ledgerSum(w, 'NPR'));
    expect(npr?.closing).toBe('900.00');
    const invoiceLine = npr?.lines.find((line) => line.kind === 'invoice');
    expect(invoiceLine?.number).toMatch(/^INV-/);
    expect(npr?.lines.some((line) => line.kind === 'payment')).toBe(true);
  });

  it('splits currencies and keeps other customers and entities out', async () => {
    const w = await newWorld();
    await issuedInvoice(w.scope, w.customer, '321.00');
    await item(w, {
      direction: 'debit',
      sourceType: 'tax_invoice',
      currency: 'USD',
      amount: '100.00',
      documentDate: '2026-11-15',
    });
    await issuedInvoice(w.scope, w.otherCustomer, '111.11');
    await issuedInvoice(await otherEntity(w), w.customer, '222.22');

    const data = await read(w, '2026-10-01', '2026-12-31');
    expect(data.sections.map((section) => section.currency)).toEqual(['NPR', 'USD']);
    const amounts = data.sections.flatMap((section) => section.lines.map((line) => line.balance));
    expect(amounts).toEqual(['321.00', '100.00']);
    for (const foreign of ['111.11', '222.22']) {
      expect(JSON.stringify(data)).not.toContain(foreign);
    }
  });

  it('puts items before From in the opening and items after To nowhere', async () => {
    const w = await newWorld();
    await item(w, {
      direction: 'debit',
      sourceType: 'tax_invoice',
      currency: 'NPR',
      amount: '300.00',
      documentDate: '2026-09-30',
    });
    await item(w, {
      direction: 'credit',
      sourceType: 'credit_note',
      currency: 'NPR',
      amount: '100.00',
      documentDate: '2026-10-15',
    });
    await item(w, {
      direction: 'debit',
      sourceType: 'tax_invoice',
      currency: 'NPR',
      amount: '50.00',
      documentDate: '2027-01-05',
    });

    const data = await read(w, '2026-10-01', '2026-12-31');
    const npr = data.sections.find((section) => section.currency === 'NPR');
    expect(npr?.opening).toBe('300.00');
    expect(npr?.lines).toHaveLength(1);
    expect(npr?.closing).toBe('200.00');
  });

  it('answers 404 for an unknown customer', async () => {
    const w = await newWorld();
    await expect(service.staffPdf(w.scope, w.recorder, randomUUID(), q)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('refuses with statement_pdf_unavailable when there is no renderer or it fails', async () => {
    const w = await newWorld();
    const noRenderer = new StatementService(db, authz, audit, null, () => NOW);
    await expect(noRenderer.staffPdf(w.scope, w.recorder, w.customer, q)).rejects.toMatchObject({
      status: 503,
      response: { code: 'statement_pdf_unavailable' },
    });

    const failing = {
      htmlToPdf: vi.fn(() => Promise.reject(new GotenbergError('down', 'network'))),
    };
    const broken = new StatementService(db, authz, audit, failing, () => NOW);
    await expect(broken.staffPdf(w.scope, w.recorder, w.customer, q)).rejects.toMatchObject({
      status: 503,
      response: { code: 'statement_pdf_unavailable' },
    });
  });

  it('gives staff the PDF and records the download', async () => {
    const w = await newWorld();
    await issuedInvoice(w.scope, w.customer, '1000.00');

    const buffer = await service.staffPdf(w.scope, w.recorder, w.customer, q);
    expect(buffer.subarray(0, 4).toString()).toBe('%PDF');
    expect(htmlToPdf).toHaveBeenCalledTimes(1);
    const html = htmlToPdf.mock.calls[0]?.[0] as string;
    expect(html).toContain('Statement of account');

    const rows = await audit.list(w.scope, {
      entityType: 'customers',
      entityId: w.customer,
      action: 'customer.statement_downloaded',
      limit: 10,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'customer.statement_downloaded',
      entityType: 'customers',
      entityId: w.customer,
      after: { from: '2026-10-01', to: '2026-12-31', via: 'staff' },
    });
  });

  it('gives a customer only their own statement, only while the switch is on', async () => {
    const w = await newWorld();
    await issuedInvoice(w.scope, w.customer, '321.00');
    await issuedInvoice(w.scope, w.otherCustomer, '111.11');
    const caller = portal(w, w.customer);

    await expect(service.portalStatus(caller, w.recorder)).resolves.toEqual({ enabled: false });
    await expect(service.portalPdf(caller, w.recorder, q)).rejects.toMatchObject({ status: 404 });

    await switchOn(w);
    await expect(service.portalStatus(caller, w.recorder)).resolves.toEqual({ enabled: true });

    const portalBuffer = await service.portalPdf(caller, w.recorder, q);
    expect(portalBuffer.subarray(0, 4).toString()).toBe('%PDF');
    const portalHtml = htmlToPdf.mock.calls.at(-1)?.[0] as string;

    htmlToPdf.mockClear();
    await service.staffPdf(w.scope, w.recorder, w.customer, q);
    const staffHtml = htmlToPdf.mock.calls.at(-1)?.[0] as string;
    expect(portalHtml).toBe(staffHtml);
    expect(portalHtml).not.toContain('111.11');

    const staff = { ...caller, orgKind: 'staff' as const, partyId: null } as Principal;
    await expect(service.portalPdf(staff, w.recorder, q)).rejects.toMatchObject({ status: 403 });

    const other = await otherEntity(w);
    await switchOn(w, other);
    const elsewhere = { ...portal(w, w.customer), organizationId: other.organizationId };
    await expect(service.portalStatus(elsewhere, w.recorder)).resolves.toEqual({ enabled: false });
    await expect(service.portalPdf(elsewhere, w.recorder, q)).rejects.toMatchObject({
      status: 404,
    });
  });
});
