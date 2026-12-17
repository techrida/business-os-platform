import { randomUUID } from 'node:crypto';
import type { Currency } from '@bos/contracts';
import type { TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { SettingsService } from '../../../platform/settings/settings.service';
import { reversalSourceId } from '../../payments/payments.service';
import { GotenbergError } from '../../quotations/render/gotenberg.client';
import { createReceivablesHarness, type ReceivablesWorld as World } from '../test/harness';
import { StatementService } from './statement.service';

vi.setConfig({ testTimeout: 90000, hookTimeout: 180000 });
const NOW = new Date('2026-12-05T06:00:00Z');
const authz = { assert: vi.fn() } as unknown as AuthzService;
const pdf = {
  htmlToPdf: vi.fn((html: string) => Promise.resolve(Buffer.from(`%PDF-1.4\n${html.length}`))),
};
const harness = createReceivablesHarness(NOW);
const { ledger, system, newWorld, otherEntity, issuedInvoice, verified, allocate } = harness;
let testDb: TestDatabase;
let service: StatementService;
let db: Db;
let audit: AuditService;

beforeAll(async () => {
  await harness.setup();
  testDb = harness.testDb;
  db = harness.db;
  audit = harness.audit;
  service = new StatementService(db, authz, audit, pdf, () => NOW);
}, 180_000);

afterAll(async () => {
  await harness.teardown();
});

const period = { from: '2026-10-01', to: '2026-12-31' };
function portal(w: World, partyId = w.customer): Principal {
  return {
    ...w.scope,
    userId: w.recorder.id,
    zitadelUserId: 'test',
    orgKind: 'customer',
    partyId,
    idpOrgId: randomUUID(),
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map([['portal.invoice.read', 'own']]),
  };
}
async function item(
  w: World,
  input: {
    direction: 'debit' | 'credit';
    sourceType: 'tax_invoice' | 'payment' | 'credit_note' | 'debit_note';
    currency: Currency;
    amount: string;
    documentDate: string;
    sourceId?: string;
  },
) {
  return withTx(
    db,
    w.scope,
    system,
    async (tx) =>
      await ledger.openItem(tx, w.scope, system, {
        side: 'receivable',
        direction: input.direction,
        partyId: w.customer,
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? randomUUID(),
        currency: input.currency,
        amount: input.amount,
        amountNpr: input.amount,
        fxRate: '1',
        ...(input.currency !== 'NPR' ? { fxSource: 'test', fxDate: input.documentDate } : {}),
        accountingDate: input.documentDate,
        documentDate: input.documentDate,
        dueDate: null,
      }),
  );
}
async function read(w: World) {
  return withTx(
    db,
    w.scope,
    system,
    async (tx) => await service.read(tx, w.scope, { customerPartyId: w.customer, ...period }),
    READ_ONLY,
  );
}
async function enabled(w: World, value: boolean) {
  await withTx(
    db,
    w.scope,
    system,
    async (tx) => await new SettingsService(db).set(tx, 'outbound.customer_statement', value),
  );
}
async function auditRows(w: World) {
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  try {
    return (
      await admin.query<{
        action: string;
        entity_type: string;
        entity_id: string;
        after: { via: string };
      }>(
        "SELECT action, entity_type, entity_id, after FROM audit.audit_events WHERE tenant_id = $1 AND action = 'customer.statement_downloaded'",
        [w.scope.tenantId],
      )
    ).rows;
  } finally {
    await admin.end();
  }
}
describe('customer statement PDF', () => {
  it('the closing balance equals the customer ledger', async () => {
    const w = await newWorld();
    const inv = await issuedInvoice(w.scope, w.customer, '1000.00');
    await issuedInvoice(w.scope, w.customer, '500.00', 'debit_note', inv);
    const payment = await verified(w, '600.00');
    await allocate(w, payment, [{ invoiceId: inv, amount: '600.00' }]);
    const result = await read(w);
    const sum = await withTx(
      db,
      w.scope,
      system,
      async (tx) =>
        (
          await tx.execute<{ sum: string }>(
            sql`SELECT COALESCE(sum(CASE WHEN direction = 'debit' THEN amount ELSE -amount END),0)::numeric(18,2)::text AS sum FROM app.open_items WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId} AND side = 'receivable' AND customer_party_id = ${w.customer} AND currency = 'NPR'`,
          )
        ).rows[0]?.sum,
      READ_ONLY,
    );
    expect(result.sections[0]?.closing).toBe(sum);
    expect(result.sections[0]?.closing).toBe('900.00');
    expect(result.sections[0]?.lines.find((l) => l.kind === 'invoice')?.number).toMatch(/^INV-/);
    expect(result.sections[0]?.lines.some((l) => l.kind === 'payment')).toBe(true);
  });
  it('splits currencies and keeps other customers and entities out', async () => {
    const w = await newWorld();
    await issuedInvoice(w.scope, w.customer, '1000.00');
    await item(w, {
      direction: 'debit',
      sourceType: 'tax_invoice',
      currency: 'USD',
      amount: '100.00',
      documentDate: '2026-11-15',
    });
    await issuedInvoice(w.scope, w.otherCustomer, '9999.00');
    await issuedInvoice(await otherEntity(w), w.customer, '8888.00');
    const foreignTenant = await newWorld();
    await issuedInvoice(foreignTenant.scope, foreignTenant.customer, '7777.00');
    const result = await read(w);
    expect(result.sections.map((s) => [s.currency, s.closing])).toEqual([
      ['NPR', '1000.00'],
      ['USD', '100.00'],
    ]);
    await expect(
      service.staffPdf(foreignTenant.scope, foreignTenant.recorder, w.customer, period),
    ).rejects.toMatchObject({ status: 404 });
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
      sourceType: 'payment',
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
    const result = await read(w);
    expect(result.sections[0]).toMatchObject({ opening: '300.00', closing: '200.00' });
    expect(result.sections[0]?.lines).toHaveLength(1);
  });
  it('answers 404 for an unknown customer', async () => {
    const w = await newWorld();
    await expect(service.staffPdf(w.scope, w.recorder, randomUUID(), period)).rejects.toMatchObject(
      { status: 404 },
    );
  });
  it('refuses with statement_pdf_unavailable when there is no renderer or it fails', async () => {
    const w = await newWorld();
    for (const renderer of [
      null,
      { htmlToPdf: () => Promise.reject(new GotenbergError('down', 'network')) },
    ]) {
      const unavailable = new StatementService(db, authz, audit, renderer, () => NOW);
      await expect(
        unavailable.staffPdf(w.scope, w.recorder, w.customer, period),
      ).rejects.toMatchObject({ status: 503, response: { code: 'statement_pdf_unavailable' } });
    }
    expect(await auditRows(w)).toHaveLength(0);
  });
  it('gives staff the PDF and records the download', async () => {
    const w = await newWorld();
    const result = await service.staffPdf(w.scope, w.recorder, w.customer, period);
    expect(result.toString()).toMatch(/^%PDF/);
    expect(pdf.htmlToPdf.mock.lastCall?.[0]).toContain('Statement of account');
    expect(await auditRows(w)).toEqual([
      expect.objectContaining({
        action: 'customer.statement_downloaded',
        entity_type: 'customers',
        entity_id: w.customer,
      }),
    ]);
  });
  it('gives a customer only their own statement, only while the switch is on', async () => {
    const w = await newWorld();
    const caller = portal(w);
    await issuedInvoice(w.scope, w.customer, '123.00');
    await issuedInvoice(w.scope, w.otherCustomer, '98765.00');
    expect(await service.portalStatus(caller, w.recorder)).toEqual({ enabled: false });
    await expect(service.portalPdf(caller, w.recorder, period)).rejects.toMatchObject({
      status: 404,
    });
    await enabled(w, true);
    expect(await service.portalStatus(caller, w.recorder)).toEqual({ enabled: true });
    await service.portalPdf(caller, w.recorder, period);
    const portalHtml = pdf.htmlToPdf.mock.lastCall?.[0];
    await service.staffPdf(w.scope, w.recorder, w.customer, period);
    expect(pdf.htmlToPdf.mock.lastCall?.[0]).toBe(portalHtml);
    expect(portalHtml).not.toContain('98,765');
    await expect(
      service.portalPdf({ ...caller, orgKind: 'staff' }, w.recorder, period),
    ).rejects.toMatchObject({ status: 403 });
    const otherScope = await otherEntity(w);
    await enabled({ ...w, scope: otherScope }, true);
    await expect(
      service.portalPdf({ ...caller, ...otherScope }, w.recorder, period),
    ).rejects.toMatchObject({ status: 404 });
    expect(await service.portalStatus({ ...caller, ...otherScope }, w.recorder)).toEqual({
      enabled: false,
    });
    expect((await auditRows(w)).map((r) => r.after.via).sort()).toEqual(['portal', 'staff']);
  });
  it('renders without a transaction holding the tenant write lock and rechecks the portal gate', async () => {
    const w = await newWorld();
    await enabled(w, true);
    const renderer = {
      htmlToPdf: vi.fn(async () => {
        // A write taking the same audit lock would time out if rendering held it.
        await enabled(w, false);
        return Buffer.from('%PDF');
      }),
    };
    const independent = new StatementService(db, authz, audit, renderer, () => NOW);
    await expect(independent.portalPdf(portal(w), w.recorder, period)).rejects.toMatchObject({
      status: 404,
    });
    expect(renderer.htmlToPdf).toHaveBeenCalledOnce();
    expect(await auditRows(w)).toHaveLength(0);
    await independent.staffPdf(w.scope, w.recorder, w.customer, period);
    expect(await auditRows(w)).toHaveLength(1);
  });
  it('keeps a reversed payment number on its debit line', async () => {
    const w = await newWorld();
    const id = await verified(w, '200.00');
    await item(w, {
      direction: 'debit',
      sourceType: 'payment',
      currency: 'NPR',
      amount: '200.00',
      documentDate: '2026-12-01',
      sourceId: reversalSourceId(id),
    });
    const result = await read(w);
    const lines = result.sections[0]?.lines;
    expect(lines?.map((l) => l.kind)).toEqual(['payment', 'payment_reversed']);
    expect(lines?.[1]?.number).toBe(lines?.[0]?.number);
    expect(lines?.[1]?.number).toMatch(/^RCPT-/);
  });
});
