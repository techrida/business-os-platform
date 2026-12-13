// The invoices a customer says a payment is for (C18, US-305): stored at submit as a hint for Finance and shown on
// the payment by number. An id that is not an issued, open tax invoice or debit note of the customer in this entity
// and the payment's currency is refused with 400 intended_invoice_not_found, and nothing is written. Real: migrations,
// the invoice guard, row security, LedgerService, PaymentsService. Rows are written the way the guards let them.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payments/intended-invoices.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { type SubmitPaymentBody } from '@bos/contracts';
import {
  documents,
  documentVersions,
  opportunities,
  partyAccounts,
  paymentIntendedInvoices,
  payments,
} from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import type { DbTransaction } from '../../platform/db/tx';
import { systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import type { SettingsService } from '../../platform/settings/settings.service';
import { LedgerService } from '../ledger/ledger.service';
import { startHarness, type Harness } from '../leads/test/harness';
import { PAYMENT_INTAKE_OWNER_TYPE } from './payment-owner.policy';
import { PaymentsService } from './payments.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;
let service: PaymentsService;
const ledger = new LedgerService();
let seq = 0;
const NOW = new Date('2026-11-21T06:00:00Z');

const notifyStub = {
  notifyUser: () => Promise.resolve(),
  notifyEmail: () => Promise.resolve(),
  nudge: () => Promise.resolve(),
} as unknown as NotifyService;

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  const settings = { get: () => Promise.resolve(7) } as unknown as SettingsService;
  service = new PaymentsService(
    h.db,
    { assert: () => undefined } as unknown as AuthzService,
    new MoneyService(h.db, settings),
    new NumberingService(),
    new AuditService(h.db),
    ledger,
    notifyStub,
    () => NOW,
  );
});

afterAll(async () => {
  await h?.stop();
});

const asSystem = <T>(work: (tx: DbTransaction) => Promise<T>, scope: TxScope = h.scopeA) =>
  withTx(h.db, scope, systemActor('test'), work);

const recorder = (): Actor => ({
  kind: 'user',
  id: h.users.salesA,
  correlationId: `test-${randomUUID()}`,
});

/** A customer of its own with a limit, so no other test's rows count. */
async function customer(): Promise<string> {
  const partyId = await h.seedCustomer();
  await asSystem((tx) =>
    tx.insert(partyAccounts).values({ ...h.scopeA, partyId, creditLimit: '1000000.00' }),
  );
  return partyId;
}

async function deal(partyId: string): Promise<string> {
  const [row] = await asSystem((tx) =>
    tx
      .insert(opportunities)
      .values({
        ...h.scopeA,
        number: `DEAL-${randomUUID().slice(0, 8)}`,
        name: 'Acme website',
        customerId: partyId,
        ownerUserId: h.users.salesA,
      })
      .returning({ id: opportunities.id }),
  );
  return row!.id;
}

/** A quotation of the deal with one version accepted at `total` (NPR, no VAT); its quotation and version ids. */
async function acceptedVersion(
  partyId: string,
  opportunityId: string,
  total: string,
): Promise<{ quotationId: string; versionId: string }> {
  return asSystem(async (tx) => {
    const one = async (q: ReturnType<typeof sql>) =>
      (await tx.execute<{ id: string }>(q)).rows[0]!.id;
    const quotationId = await one(
      sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
          VALUES (${h.scopeA.tenantId}, ${h.scopeA.organizationId}, ${`QT-${randomUUID().slice(0, 8)}`},
                  ${partyId}, ${opportunityId}) RETURNING id`,
    );
    const versionId = await one(
      sql`INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
          VALUES (${h.scopeA.tenantId}, ${h.scopeA.organizationId}, ${quotationId}, 1, 'NPR', '2026-11-09', '2026-12-09')
          RETURNING id`,
    );
    await tx.execute(sql`
      UPDATE app.quotation_versions
         SET status = 'accepted', subtotal = ${total}, taxable_amount = ${total}, tax_amount = 0, total = ${total},
             fx_rate = 1, amount_npr = ${total}, npr_taxable_amount = ${total},
             content_sha256 = sha256('content'::bytea), snapshot_sha256 = sha256('snapshot'::bytea)
       WHERE id = ${versionId}`);
    return { quotationId, versionId };
  });
}

/** A confirmed order of `total` in `currency` at `fxRate` NPR per unit (no VAT); its id. */
async function confirmedOrder(
  partyId: string,
  total: string,
  currency: 'NPR' | 'USD' = 'NPR',
  fxRate = '1',
): Promise<string> {
  const quotation = await acceptedVersion(partyId, await deal(partyId), total);
  seq += 1;
  const amountNpr = (Number(total) * Number(fxRate)).toFixed(2);
  const fx = currency === 'NPR' ? sql`NULL, NULL` : sql`'nrb', '2026-11-19'::date`;
  return asSystem(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.sales_orders (tenant_id, organization_id, number, seq, fiscal_year, customer_party_id,
            quotation_id, quotation_version_id, status, currency, subtotal, discount_amount, taxable_amount, tax_amount,
            total, fx_rate, fx_source, fx_date, amount_npr, credit_days, confirmed_at)
          VALUES (${h.scopeA.tenantId}, ${h.scopeA.organizationId}, ${`SO-2083/84-${String(seq).padStart(5, '0')}`},
            ${seq}, '2083/84', ${partyId}, ${quotation.quotationId}, ${quotation.versionId}, 'confirmed', ${currency},
            ${total}, 0, ${total}, 0, ${total}, ${fxRate}, ${fx}, ${amountNpr}, 30, now())
          RETURNING id`);
    return rows[0]!.id;
  });
}

/**
 * An invoice taken through draft and approved to `status` the way the guard (invoices_guard) lets it: a tax invoice
 * of the order (or, in another entity, a manual one), or a credit note on `original`. An issued one leaves its open
 * receivable item at `fxRate` unless `open` is false (an issued invoice with nothing left to pay).
 */
async function invoice(
  partyId: string,
  orderId: string | null,
  total: string,
  options: {
    currency?: 'NPR' | 'USD';
    fxRate?: string;
    original?: string;
    status?: 'draft' | 'approved' | 'issued';
    open?: boolean;
    scope?: TxScope;
  } = {},
): Promise<string> {
  const {
    currency = 'NPR',
    fxRate = '1',
    original,
    status = 'issued',
    open = true,
    scope = h.scopeA,
  } = options;
  const id = randomUUID();
  const kind = original === undefined ? 'tax_invoice' : 'credit_note';
  const amountNpr = (Number(total) * Number(fxRate)).toFixed(2);
  seq += 1;
  await asSystem(async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.invoices (id, tenant_id, organization_id, kind, status, customer_party_id, sales_order_id,
                                original_invoice_id, manual_reason, note_reason, currency, subtotal,
                                taxable_vat_amount, tax_amount, total)
      VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${kind}, 'draft', ${partyId}, ${orderId},
              ${original ?? null}, ${orderId === null && original === undefined ? 'Test' : null},
              ${original === undefined ? null : 'Not delivered'}, ${currency}, ${total}, ${total}, 0, ${total})`);
    if (status === 'draft') return;
    await tx.execute(
      sql`UPDATE app.invoices SET status = 'approved', version = version + 1 WHERE id = ${id}`,
    );
    if (status === 'approved') return;
    await tx.execute(sql`
      UPDATE app.invoices
         SET status = 'issued', number = ${`INV-${id.slice(0, 8)}`}, seq = ${seq}, fiscal_year = '2083/84',
             issue_date = '2026-11-20', issue_date_bs = '2083-08-05', due_date = '2026-12-20', fx_rate = ${fxRate},
             fx_source = ${currency === 'NPR' ? null : 'nrb'}, fx_date = ${currency === 'NPR' ? null : '2026-11-20'},
             amount_npr = ${amountNpr}, seller_snapshot = '{}'::jsonb, buyer_snapshot = '{}'::jsonb,
             content_hash = sha256('invoice'::bytea), issued_at = now(), version = version + 1
       WHERE id = ${id}`);
  }, scope);
  if (status === 'issued' && open) {
    await asSystem(
      (tx) =>
        ledger.openItem(tx, scope, systemActor('test'), {
          side: 'receivable',
          direction: original === undefined ? 'debit' : 'credit',
          partyId,
          sourceType: kind,
          sourceId: id,
          currency,
          amount: total,
          amountNpr,
          fxRate,
          ...(currency === 'NPR' ? {} : { fxSource: 'nrb', fxDate: '2026-11-20' }),
          accountingDate: '2026-11-20',
          documentDate: '2026-11-20',
        }),
      scope,
    );
  }
  return id;
}

/** A proof uploaded for `customerId` before the payment exists, with one clean version. */
async function proof(scope: TxScope, customerId: string): Promise<string> {
  const documentId = randomUUID();
  const versionId = randomUUID();
  await asSystem(async (tx) => {
    await tx.insert(documents).values({
      id: documentId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerType: PAYMENT_INTAKE_OWNER_TYPE,
      ownerId: customerId,
      createdBy: h.users.salesA,
    });
    await tx.insert(documentVersions).values({
      id: versionId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      documentId,
      version: 1,
      filename: 'slip.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 1000,
      storageKey: `${scope.tenantId}/${versionId}`,
      status: 'clean',
      uploadedBy: h.users.salesA,
    });
  }, scope);
  return documentId;
}

/** A staff payment of 600.00 NPR for `customerId` in entity A naming `intendedInvoiceIds`. */
async function submit(customerId: string, intendedInvoiceIds: string[]) {
  const body: SubmitPaymentBody = {
    customerId,
    currency: 'NPR',
    amount: '600.00',
    tdsWithheld: '0.00',
    method: 'bank_transfer',
    receivedOn: '2026-11-08',
    proofDocumentIds: [await proof(h.scopeA, customerId)],
    intendedInvoiceIds,
  };
  return service.submit(h.scopeA, recorder(), body, 'staff', randomUUID());
}

/** The 400 `promise` rejects with: its code and refused ids. */
async function refusalOf(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof BadRequestException) {
      return { status: error.getStatus(), body: error.getResponse() };
    }
    throw error;
  }
  throw new Error('expected the submit to fail');
}

const paymentsOf = (customerId: string) =>
  asSystem((tx) =>
    tx
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(eq(payments.tenantId, h.scopeA.tenantId), eq(payments.customerPartyId, customerId)),
      ),
  );

const intendedRows = (paymentId: string) =>
  asSystem((tx) =>
    tx
      .select({ invoiceId: paymentIntendedInvoices.invoiceId })
      .from(paymentIntendedInvoices)
      .where(
        and(
          eq(paymentIntendedInvoices.tenantId, h.scopeA.tenantId),
          eq(paymentIntendedInvoices.paymentId, paymentId),
        ),
      ),
  );

const numberOf = async (invoiceId: string) =>
  (
    await asSystem((tx) =>
      tx.execute<{ number: string }>(sql`SELECT number FROM app.invoices WHERE id = ${invoiceId}`),
    )
  ).rows[0]!.number;

describe('intended invoices (C18)', () => {
  it('stores the intended invoices and shows them on the payment by number', async () => {
    const party = await customer();
    const order = await confirmedOrder(party, '1000.00');
    const inv1 = await invoice(party, order, '300.00');
    const inv2 = await invoice(party, order, '500.00');
    const dto = await submit(party, [inv2, inv1]);
    const expected = [
      { id: inv1, number: await numberOf(inv1) },
      { id: inv2, number: await numberOf(inv2) },
    ].sort((a, b) => a.number.localeCompare(b.number));
    expect(dto.intendedInvoices).toEqual(expected);
    expect((await service.get(h.scopeA, dto.id)).intendedInvoices).toEqual(expected);
  });

  it('accepts an invoice id written in upper case, once', async () => {
    const party = await customer();
    const inv = await invoice(party, await confirmedOrder(party, '1000.00'), '300.00');
    const dto = await submit(party, [inv.toUpperCase(), inv]);
    expect(dto.intendedInvoices).toEqual([{ id: inv, number: await numberOf(inv) }]);
  });

  it('refuses an invoice of another customer with 400 intended_invoice_not_found and writes nothing', async () => {
    const partyA = await customer();
    const partyB = await customer();
    const invB = await invoice(partyB, await confirmedOrder(partyB, '1000.00'), '300.00');
    const before = await paymentsOf(partyA);
    const refusal = await refusalOf(submit(partyA, [invB]));
    expect(refusal.status).toBe(400);
    expect(refusal.body).toMatchObject({
      code: 'intended_invoice_not_found',
      details: { invoiceIds: [invB] },
    });
    expect(await paymentsOf(partyA)).toEqual(before);
    const named = await asSystem((tx) =>
      tx
        .select({ id: paymentIntendedInvoices.id })
        .from(paymentIntendedInvoices)
        .where(
          and(
            eq(paymentIntendedInvoices.tenantId, h.scopeA.tenantId),
            eq(paymentIntendedInvoices.invoiceId, invB),
          ),
        ),
    );
    expect(named).toEqual([]);
  });

  it('refuses a draft, a credit note, a settled invoice and another currency', async () => {
    const party = await customer();
    const order = await confirmedOrder(party, '1000.00');
    const issued = await invoice(party, order, '300.00');
    const cases = [
      await invoice(party, order, '100.00', { status: 'draft' }),
      await invoice(party, order, '50.00', { original: issued }),
      await invoice(party, order, '100.00', { open: false }),
      await invoice(party, await confirmedOrder(party, '10.00', 'USD', '133'), '10.00', {
        currency: 'USD',
        fxRate: '133',
      }),
    ];
    for (const id of cases) {
      const refusal = await refusalOf(submit(party, [id]));
      expect(refusal.status).toBe(400);
      expect(refusal.body).toMatchObject({
        code: 'intended_invoice_not_found',
        details: { invoiceIds: [id] },
      });
    }
  });

  it('refuses an invoice of another entity', async () => {
    const party = await customer();
    const other = await invoice(party, null, '300.00', { scope: h.scopeB });
    const refusal = await refusalOf(submit(party, [other]));
    expect(refusal.status).toBe(400);
    expect(refusal.body).toMatchObject({ code: 'intended_invoice_not_found' });
  });

  it('names the same invoice twice as one row', async () => {
    const party = await customer();
    const inv1 = await invoice(party, await confirmedOrder(party, '1000.00'), '300.00');
    const dto = await submit(party, [inv1, inv1]);
    expect(await intendedRows(dto.id)).toEqual([{ invoiceId: inv1 }]);
    expect(dto.intendedInvoices).toEqual([{ id: inv1, number: await numberOf(inv1) }]);
  });
});
