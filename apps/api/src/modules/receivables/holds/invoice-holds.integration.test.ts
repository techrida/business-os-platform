// Integration test of invoice holds (unit C24, US-310) on a real Postgres (Testcontainers, needs Docker). Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/receivables/holds/invoice-holds.integration.test.ts
//
// Finance opens a dispute or a plain hold on an issued invoice through InvoiceHoldsService and resolves it with a
// note; Finance and the order owner get a bell notice each time. Real: migrations, every query as bos_app (the tenant
// row rule on invoice_holds), the invoice guard, the audit trail, NotifyService and the pure can() on the acting
// principal (../../leads/test/harness.ts). Seeded directly: issued invoices with their debit open item, and for the
// order owner a deal, an accepted quotation owned by salesA and a confirmed sales order, the way the guards let them.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  InvoiceHoldDtoSchema,
  type OpenInvoiceHoldBody,
  type ResolveInvoiceHoldBody,
} from '@bos/contracts';
import { invoiceHolds, invoices, notifications, opportunities, partyAccounts } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import type { CoreConfig } from '../../../platform/config/config';
import { systemActor, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { SqlUsersStore } from '../../../platform/users/users.store';
import { startHarness, type Harness } from '../../leads/test/harness';
import { LedgerService } from '../../ledger/ledger.service';
import { InvoiceHoldsService } from './invoice-holds.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;
let holds: InvoiceHoldsService;
let finance: string;
let manager: string;
let customerId: string;
const ledger = new LedgerService();
const system = systemActor('invoice-hold-test');
/** The invoice number sequence (one per kind and fiscal year). */
let nextSeq = 1;
/** The sales order number sequence. */
let seq = 0;

/** An issued NPR tax invoice of `total` for `partyId` in `scope`, with its debit open item (due 2026-12-01). */
async function issuedInvoice(scope: TxScope, partyId: string, total: string): Promise<string> {
  return withTx(h.db, scope, system, async (tx) => {
    const inserted = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.invoices
            (tenant_id, organization_id, kind, customer_party_id, manual_reason, currency, subtotal,
             discount_amount, taxable_vat_amount, tax_amount, total)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'tax_invoice', ${partyId}, 'One-off sale', 'NPR',
                  ${total}, 0, ${total}, 0, ${total})
          RETURNING id`,
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('invoice insert returned no row');
    const n = nextSeq++;
    await tx.execute(
      sql`UPDATE app.invoices
             SET status = 'issued', number = ${`INV-2083/84-${String(n).padStart(5, '0')}`}, seq = ${n},
                 fiscal_year = '2083/84', issue_date = '2026-11-01', issue_date_bs = '2083-07-15',
                 due_date = '2026-12-01', fx_rate = 1, amount_npr = total,
                 seller_snapshot = '{"name": "Techrida Pvt. Ltd."}', buyer_snapshot = '{"name": "Acme"}',
                 content_hash = decode(repeat('ab', 32), 'hex'), issued_at = now()
           WHERE id = ${id}`,
    );
    await ledger.openItem(tx, scope, system, {
      side: 'receivable',
      direction: 'debit',
      partyId,
      sourceType: 'tax_invoice',
      sourceId: id,
      currency: 'NPR',
      amount: total,
      amountNpr: total,
      fxRate: '1',
      accountingDate: '2026-11-01',
      documentDate: '2026-11-01',
      dueDate: '2026-12-01',
    });
    return id;
  });
}

/** A draft NPR tax invoice of `total` for `partyId`: no number, no open item, so it takes no hold. */
async function draftInvoice(scope: TxScope, partyId: string, total: string): Promise<string> {
  return withTx(h.db, scope, system, async (tx) => {
    const inserted = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.invoices
            (tenant_id, organization_id, kind, customer_party_id, manual_reason, currency, subtotal,
             discount_amount, taxable_vat_amount, tax_amount, total)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'tax_invoice', ${partyId}, 'One-off sale', 'NPR',
                  ${total}, 0, ${total}, 0, ${total})
          RETURNING id`,
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) throw new Error('invoice insert returned no row');
    return id;
  });
}

const asSystem = <T>(work: (tx: DbTransaction) => Promise<T>) =>
  withTx(h.db, h.scopeA, system, work);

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

/** A quotation owned by salesA with one version accepted at `total` (NPR, no VAT); its quotation and version ids. */
async function acceptedVersion(
  partyId: string,
  opportunityId: string,
  total: string,
): Promise<{ quotationId: string; versionId: string }> {
  return asSystem(async (tx) => {
    const one = async (q: ReturnType<typeof sql>) =>
      (await tx.execute<{ id: string }>(q)).rows[0]!.id;
    const quotationId = await one(
      sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id, owner_user_id)
          VALUES (${h.scopeA.tenantId}, ${h.scopeA.organizationId}, ${`QT-${randomUUID().slice(0, 8)}`},
                  ${partyId}, ${opportunityId}, ${h.users.salesA}) RETURNING id`,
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

/** A confirmed NPR order of `total` (no VAT) on a quotation of a deal of its own; its id. */
async function confirmedOrder(partyId: string, total: string): Promise<string> {
  const quotation = await acceptedVersion(partyId, await deal(partyId), total);
  seq += 1;
  return asSystem(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.sales_orders (tenant_id, organization_id, number, seq, fiscal_year, customer_party_id,
            quotation_id, quotation_version_id, status, currency, subtotal, discount_amount, taxable_amount, tax_amount,
            total, fx_rate, fx_source, fx_date, amount_npr, credit_days, confirmed_at)
          VALUES (${h.scopeA.tenantId}, ${h.scopeA.organizationId}, ${`SO-2083/84-${String(seq).padStart(5, '0')}`},
            ${seq}, '2083/84', ${partyId}, ${quotation.quotationId}, ${quotation.versionId}, 'confirmed', 'NPR',
            ${total}, 0, ${total}, 0, ${total}, 1, NULL, NULL, ${total}, 30, now())
          RETURNING id`);
    return rows[0]!.id;
  });
}

/** An issued NPR tax invoice of the order, taken through draft and approved the way invoices_guard lets it. */
async function orderInvoice(partyId: string, orderId: string, total: string): Promise<string> {
  const id = randomUUID();
  const n = nextSeq++;
  await asSystem(async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.invoices (id, tenant_id, organization_id, kind, status, customer_party_id, sales_order_id,
                                currency, subtotal, taxable_vat_amount, tax_amount, total)
      VALUES (${id}, ${h.scopeA.tenantId}, ${h.scopeA.organizationId}, 'tax_invoice', 'draft', ${partyId}, ${orderId},
              'NPR', ${total}, ${total}, 0, ${total})`);
    await tx.execute(
      sql`UPDATE app.invoices SET status = 'approved', version = version + 1 WHERE id = ${id}`,
    );
    await tx.execute(sql`
      UPDATE app.invoices
         SET status = 'issued', number = ${`INV-${id.slice(0, 8)}`}, seq = ${n}, fiscal_year = '2083/84',
             issue_date = '2026-11-20', issue_date_bs = '2083-08-05', due_date = '2026-12-20', fx_rate = 1,
             amount_npr = ${total}, seller_snapshot = '{}'::jsonb, buyer_snapshot = '{}'::jsonb,
             content_hash = sha256('invoice'::bytea), issued_at = now(), version = version + 1
       WHERE id = ${id}`);
    await ledger.openItem(tx, h.scopeA, system, {
      side: 'receivable',
      direction: 'debit',
      partyId,
      sourceType: 'tax_invoice',
      sourceId: id,
      currency: 'NPR',
      amount: total,
      amountNpr: total,
      fxRate: '1',
      accountingDate: '2026-11-20',
      documentDate: '2026-11-20',
    });
  });
  return id;
}

const open = (invoiceId: string, body: OpenInvoiceHoldBody, key = randomUUID()) => {
  const { scope, actor } = h.caller.current();
  return holds.open(scope, actor, invoiceId, body, key).then((d) => InvoiceHoldDtoSchema.parse(d));
};

const resolve = (holdId: string, body: ResolveInvoiceHoldBody, key = randomUUID()) => {
  const { scope, actor } = h.caller.current();
  return holds.resolve(scope, actor, holdId, body, key).then((d) => InvoiceHoldDtoSchema.parse(d));
};

const list = (invoiceId: string) => {
  const { scope, actor } = h.caller.current();
  return holds.list(scope, actor, invoiceId);
};

const noticesOf = (dedupeKey: string) =>
  asSystem((tx) =>
    tx
      .select({
        userId: notifications.userId,
        title: notifications.title,
        link: notifications.link,
      })
      .from(notifications)
      .where(and(eq(notifications.tenantId, h.tenantId), eq(notifications.dedupeKey, dedupeKey))),
  );

const invoiceRow = (id: string) =>
  asSystem((tx) =>
    tx
      .select({ version: invoices.version, updatedAt: invoices.updatedAt, status: invoices.status })
      .from(invoices)
      .where(eq(invoices.id, id)),
  );

const openHoldCount = async (invoiceId: string) =>
  (
    await asSystem((tx) =>
      tx
        .select({ id: invoiceHolds.id })
        .from(invoiceHolds)
        .where(and(eq(invoiceHolds.invoiceId, invoiceId), eq(invoiceHolds.status, 'open'))),
    )
  ).length;

/** The error a promise rejects with; fails the test when it fulfils. */
async function refusal(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
}

/** The `code` of a Nest HTTP exception's response body. */
const codeOf = (error: unknown) =>
  (error as { getResponse?: () => { code?: string } }).getResponse?.().code;

const count = (ids: string[], id: string) => ids.filter((x) => x === id).length;

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  const authz = h.authz as unknown as AuthzService;
  // The harness's NotifyService directory has no role lookup, so notifyRole runs on the real users store here.
  const store = new SqlUsersStore(h.db);
  const notify = new NotifyService(
    h.db,
    { WORKSPACE_PUBLIC_URL: 'https://app.example.test' } as CoreConfig,
    {
      userIdsWithRole: (...args: Parameters<SqlUsersStore['userIdsWithRole']>) =>
        store.userIdsWithRole(...args),
    } as unknown as UserDirectory,
    { add: () => Promise.resolve() } as unknown as Queue,
  );
  holds = new InvoiceHoldsService(h.db, authz, new AuditService(h.db), notify);
  finance = await h.member({ roles: ['finance'], displayName: 'Bina Finance' });
  manager = await h.member({ roles: ['management'], displayName: 'Mona Manager' });
  customerId = await h.seedCustomer();
});

afterAll(async () => {
  await h?.stop();
});

describe('opening a hold', () => {
  it("Finance opens a dispute with an amount; the list shows it with the opener's name", async () => {
    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    await h.actAs(finance);
    const dto = await open(inv, {
      kind: 'dispute',
      reason: 'Quantity is wrong',
      amountDisputed: '400.00',
    });
    expect(dto).toMatchObject({
      invoiceId: inv,
      kind: 'dispute',
      reason: 'Quantity is wrong',
      status: 'open',
      version: 1,
      openedByName: 'Bina Finance',
      amountDisputed: '400.00',
      resolvedByName: null,
      resolvedAt: null,
      resolution: null,
    });
    expect(await list(inv)).toEqual([dto]);
    expect((await h.auditOf(dto.id)).map((e) => e.action)).toContain('invoice_hold.opened');
  });

  it('refuses a second open hold, also when two opens race', async () => {
    await h.actAs(finance);
    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    await open(inv, { kind: 'on_hold', reason: 'Waiting for the PO' });
    const second = await refusal(open(inv, { kind: 'dispute', reason: 'Wrong rate' }));
    expect(second).toBeInstanceOf(ConflictException);
    expect(codeOf(second)).toBe('invoice_hold_open');

    const raced = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const results = await Promise.allSettled([
      open(raced, { kind: 'on_hold', reason: 'First' }),
      open(raced, { kind: 'on_hold', reason: 'Second' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected');
    expect(lost?.status === 'rejected' ? codeOf(lost.reason) : undefined).toBe('invoice_hold_open');
    expect(await openHoldCount(raced)).toBe(1);
  });

  it('leaves the invoice row untouched', async () => {
    await h.actAs(finance);
    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const before = await invoiceRow(inv);
    const dto = await open(inv, { kind: 'dispute', reason: 'Quantity is wrong' });
    expect(await invoiceRow(inv)).toEqual(before);
    await resolve(dto.id, { resolution: 'Customer agreed', expectedVersion: 1 });
    expect(await invoiceRow(inv)).toEqual(before);
  });

  it("refuses a draft, an unknown invoice, another entity's invoice and a disputed amount above what is owed", async () => {
    await h.actAs(finance);
    const draft = await draftInvoice(h.scopeA, customerId, '1000.00');
    const notOpen = await refusal(open(draft, { kind: 'on_hold', reason: 'Not yet' }));
    expect(notOpen).toBeInstanceOf(ConflictException);
    expect(codeOf(notOpen)).toBe('invoice_not_open');

    await expect(open(randomUUID(), { kind: 'on_hold', reason: 'Unknown' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const other = await issuedInvoice(h.scopeB, customerId, '1000.00');
    await expect(open(other, { kind: 'on_hold', reason: 'Elsewhere' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const tooHigh = await refusal(
      open(inv, { kind: 'dispute', reason: 'All of it', amountDisputed: '1000.01' }),
    );
    expect(tooHigh).toBeInstanceOf(BadRequestException);
    expect(codeOf(tooHigh)).toBe('disputed_amount_too_high');
    await expect(
      open(inv, { kind: 'dispute', reason: 'All of it', amountDisputed: '1000.00' }),
    ).resolves.toMatchObject({ amountDisputed: '1000.00' });
  });

  it('refuses a role without receivables.hold.manage and a system actor; Management may list', async () => {
    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    h.as('salesA', 'sales');
    await expect(open(inv, { kind: 'on_hold', reason: 'Sales' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      holds.open(h.scopeA, systemActor('x'), inv, { kind: 'on_hold', reason: 'Job' }, randomUUID()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await h.actAs(manager);
    await expect(list(inv)).resolves.toEqual([]);
    await expect(open(inv, { kind: 'on_hold', reason: 'Management' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('notifies Finance and the order owner once each, and replays a retried key', async () => {
    await h.actAs(finance);
    const party = await customer();
    const inv = await orderInvoice(party, await confirmedOrder(party, '500.00'), '500.00');
    const key = randomUUID();
    const body: OpenInvoiceHoldBody = { kind: 'dispute', reason: 'Wrong rate' };
    const first = await open(inv, body, key);
    const again = await open(inv, body, key);
    expect(again.id).toBe(first.id);

    const notices = await noticesOf(`invoice.hold_opened:${first.id}`);
    const users = notices.map((n) => n.userId);
    expect(count(users, finance)).toBe(1);
    expect(count(users, h.users.salesA)).toBe(1);
    expect(notices[0]).toMatchObject({
      title: `Invoice INV-${inv.slice(0, 8)} was put on hold`,
      link: `/invoices/${inv}`,
    });

    const plain = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const unordered = await open(plain, { kind: 'on_hold', reason: 'No order' });
    const plainUsers = (await noticesOf(`invoice.hold_opened:${unordered.id}`)).map(
      (n) => n.userId,
    );
    expect(count(plainUsers, finance)).toBe(1);
    expect(count(plainUsers, h.users.salesA)).toBe(0);
  });
});

describe('resolving a hold', () => {
  it('resolves with a note; the list shows who resolved it', async () => {
    await h.actAs(finance);
    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const opened = await open(inv, { kind: 'dispute', reason: 'Quantity is wrong' });
    const done = await resolve(opened.id, { resolution: 'Credit note issued', expectedVersion: 1 });
    expect(done).toMatchObject({
      id: opened.id,
      status: 'resolved',
      version: 2,
      resolvedByName: 'Bina Finance',
      resolution: 'Credit note issued',
    });
    expect(done.resolvedAt).not.toBeNull();
    expect(await list(inv)).toEqual([done]);
    expect((await h.auditOf(opened.id)).map((e) => e.action)).toContain('invoice_hold.resolved');
  });

  it('refuses resolving twice', async () => {
    await h.actAs(finance);
    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const opened = await open(inv, { kind: 'on_hold', reason: 'Waiting for the PO' });
    await resolve(opened.id, { resolution: 'PO arrived', expectedVersion: 1 });
    const twice = await refusal(resolve(opened.id, { resolution: 'Again', expectedVersion: 2 }));
    expect(twice).toBeInstanceOf(ConflictException);
    expect(codeOf(twice)).toBe('invoice_hold_resolved');
  });

  it('refuses a stale version', async () => {
    await h.actAs(finance);
    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const opened = await open(inv, { kind: 'on_hold', reason: 'Waiting for the PO' });
    const stale = await refusal(
      resolve(opened.id, { resolution: 'PO arrived', expectedVersion: 5 }),
    );
    expect(stale).toBeInstanceOf(ConflictException);
    expect(codeOf(stale)).not.toBe('invoice_hold_resolved');
    expect(await openHoldCount(inv)).toBe(1);
  });

  it('lets a new hold open after the last one is resolved', async () => {
    await h.actAs(finance);
    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const first = await open(inv, { kind: 'on_hold', reason: 'Waiting for the PO' });
    await resolve(first.id, { resolution: 'PO arrived', expectedVersion: 1 });
    const second = await open(inv, { kind: 'dispute', reason: 'Wrong rate' });
    expect((await list(inv)).map((x) => x.id)).toEqual([second.id, first.id]);
  });

  it("refuses an unknown hold, another entity's hold and a role without the grant", async () => {
    await h.actAs(finance);
    await expect(
      resolve(randomUUID(), { resolution: 'Unknown', expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const other = await issuedInvoice(h.scopeB, customerId, '1000.00');
    const [foreign] = await withTx(h.db, h.scopeB, system, (tx) =>
      tx
        .insert(invoiceHolds)
        .values({
          ...h.scopeB,
          invoiceId: other,
          kind: 'on_hold',
          reason: 'Entity B hold',
          openedBy: finance,
        })
        .returning({ id: invoiceHolds.id }),
    );
    await expect(
      resolve(foreign!.id, { resolution: 'Elsewhere', expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const inv = await issuedInvoice(h.scopeA, customerId, '1000.00');
    const opened = await open(inv, { kind: 'on_hold', reason: 'Waiting for the PO' });
    h.as('salesA', 'sales');
    await expect(
      resolve(opened.id, { resolution: 'Sales', expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('notifies Finance and the order owner when resolved', async () => {
    await h.actAs(finance);
    const party = await customer();
    const inv = await orderInvoice(party, await confirmedOrder(party, '500.00'), '500.00');
    const opened = await open(inv, { kind: 'dispute', reason: 'Wrong rate' });
    await resolve(opened.id, { resolution: 'Rate corrected', expectedVersion: 1 });
    const notices = await noticesOf(`invoice.hold_resolved:${opened.id}`);
    const users = notices.map((n) => n.userId);
    expect(count(users, finance)).toBe(1);
    expect(count(users, h.users.salesA)).toBe(1);
    expect(notices[0]).toMatchObject({
      title: `The hold on invoice INV-${inv.slice(0, 8)} was resolved`,
      link: `/invoices/${inv}`,
    });
  });
});
