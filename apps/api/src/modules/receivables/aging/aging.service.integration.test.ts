// C19: the aging read against a real database. Totals reconcile to open_item_balances as of today, the project split
// adds up to the customer row, a past as-of date leaves out later allocations and documents, the filters and the pager
// narrow the rows but the totals follow the filters only, and another entity sees nothing. Real: migrations, the
// invoice and quotation guards, row security, LedgerService. Setup copied from credit-hold-position.integration.test.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { type ArAgingQuery, ArAgingQuerySchema, type ArAgingReport } from '@bos/contracts';
import { invoiceHolds, opportunities, partyAccounts } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AuthzService } from '../../../platform/authz/authz.service';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { systemActor, withTx } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import { startHarness, type Harness } from '../../leads/test/harness';
import { readAgingItems } from './aging-query';
import { AgingService } from './aging.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;
let aging: AgingService;
const ledger = new LedgerService();
let seq = 0;
const NOW = new Date('2026-12-25T06:00:00Z');
const allow = { assert: () => undefined } as unknown as AuthzService;

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  aging = new AgingService(h.db, allow, () => NOW);
});

afterAll(async () => {
  await h?.stop();
});

const query = (over: Partial<ArAgingQuery> = {}) => ArAgingQuerySchema.parse(over);

const asSystem = <T>(work: (tx: DbTransaction) => Promise<T>, scope: TxScope = h.scopeA) =>
  withTx(h.db, scope, systemActor('test'), work);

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

/** A confirmed order of `total` in `currency` at `fxRate` NPR per unit (no VAT), on a quotation of a deal of its own. */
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
 * An invoice taken through draft and approved to issued the way the guard (invoices_guard) lets it: a tax invoice of
 * the order (a manual one when `orderId` is null), or a credit note on `original`. Its open receivable item is a
 * debit, or a credit for a note, with document date 2026-11-20 (no due date, so it ages from that day).
 */
async function invoice(
  partyId: string,
  orderId: string | null,
  total: string,
  options: { currency?: 'NPR' | 'USD'; original?: string; scope?: TxScope } = {},
): Promise<string> {
  const { currency = 'NPR', original, scope = h.scopeA } = options;
  const fxRate = currency === 'NPR' ? '1' : '133.50';
  const id = randomUUID();
  const kind = original === undefined ? 'tax_invoice' : 'credit_note';
  const amountNpr = (Number(total) * Number(fxRate)).toFixed(2);
  seq += 1;
  await asSystem(async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.invoices (id, tenant_id, organization_id, kind, status, customer_party_id, sales_order_id,
                                manual_reason, original_invoice_id, note_reason, currency, subtotal,
                                taxable_vat_amount, tax_amount, total)
      VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${kind}, 'draft', ${partyId}, ${orderId}::uuid,
              ${orderId === null && original === undefined ? 'Walk-in sale' : null}, ${original ?? null},
              ${original === undefined ? null : 'Not delivered'}, ${currency}, ${total}, ${total}, 0, ${total})`);
    await tx.execute(
      sql`UPDATE app.invoices SET status = 'approved', version = version + 1 WHERE id = ${id}`,
    );
    await tx.execute(sql`
      UPDATE app.invoices
         SET status = 'issued', number = ${`INV-${id.slice(0, 8)}`}, seq = ${seq}, fiscal_year = '2083/84',
             issue_date = '2026-11-20', issue_date_bs = '2083-08-05', due_date = '2026-12-20', fx_rate = ${fxRate},
             fx_source = ${currency === 'NPR' ? null : 'nrb'}, fx_date = ${currency === 'NPR' ? null : '2026-11-20'},
             amount_npr = ${amountNpr}, seller_snapshot = '{}'::jsonb, buyer_snapshot = '{}'::jsonb,
             content_hash = sha256('invoice'::bytea), issued_at = now(), version = version + 1
       WHERE id = ${id}`);
  }, scope);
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
  return id;
}

/** A manual project of the customer delivering `orderId`; its id. */
async function project(partyId: string, orderId: string, name: string): Promise<string> {
  return asSystem(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.projects (tenant_id, organization_id, code, name, origin, type, customer_party_id,
            project_manager_user_id, manual_reason, sales_order_id)
          VALUES (${h.scopeA.tenantId}, ${h.scopeA.organizationId}, ${`PRJ-${randomUUID().slice(0, 8)}`}, ${name},
                  'manual', 'software', ${partyId}, ${h.users.salesA}, 'No handover yet', ${orderId}::uuid)
          RETURNING id`,
    );
    return rows[0]!.id;
  });
}

/** A customer with order O1 (invoices 100.00 and 50.00) and order O2 (invoice 30.00). */
async function customerWithTwoOrders() {
  const party = await customer();
  const o1 = await confirmedOrder(party, '150.00');
  const o2 = await confirmedOrder(party, '30.00');
  await invoice(party, o1, '100.00');
  await invoice(party, o1, '50.00');
  await invoice(party, o2, '30.00');
  return { party, o1, o2 };
}

const rowsOf = (report: ArAgingReport, party: string) =>
  report.rows.filter((r) => r.customerId === party);

describe('AgingService.report', () => {
  it('totals equal the open receivable debits as of today', async () => {
    await customerWithTwoOrders();
    const { report } = await aging.report(h.scopeA, query());
    expect(report.asOf).toBe('2026-12-25');
    expect(report.groupBy).toBe('customer');
    const sum = await asSystem((tx) =>
      tx.execute<{ total: string }>(
        sql`SELECT COALESCE(sum(open_amount), 0)::numeric(18, 2)::text AS total FROM app.open_item_balances
             WHERE tenant_id = ${h.scopeA.tenantId} AND organization_id = ${h.scopeA.organizationId}
               AND side = 'receivable' AND direction = 'debit' AND open_amount > 0 AND currency = 'NPR'`,
      ),
    );
    expect(report.totals.find((t) => t.currency === 'NPR')?.totalOpen).toBe(sum.rows[0]?.total);
  });

  it('splits a customer by project with a No project group', async () => {
    const { party, o1 } = await customerWithTwoOrders();
    const projectId = await project(party, o1, 'Rollout');
    const byProject = rowsOf(
      (await aging.report(h.scopeA, query({ groupBy: 'project' }))).report,
      party,
    );
    expect(byProject.map((r) => [r.projectId, r.projectName, r.totalOpen])).toEqual([
      [projectId, 'Rollout', '150.00'],
      [null, null, '30.00'],
    ]);
    const byCustomer = rowsOf((await aging.report(h.scopeA, query())).report, party);
    expect(byCustomer.map((r) => [r.projectId, r.totalOpen])).toEqual([[null, '180.00']]);
  });

  it('shows a past as-of date without later allocations and later documents', async () => {
    const party = await customer();
    const debit = await invoice(party, null, '100.00');
    const credit = await invoice(party, null, '40.00', { original: debit });
    await asSystem(async (tx) => {
      const { rows } = await tx.execute<{ id: string; source_id: string }>(
        sql`SELECT id, source_id FROM app.open_items WHERE source_id IN (${debit}, ${credit})`,
      );
      const itemOf = (sourceId: string) => rows.find((r) => r.source_id === sourceId)!.id;
      await ledger.allocate(tx, h.scopeA, systemActor('test'), {
        debitItemId: itemOf(debit),
        creditItemId: itemOf(credit),
        amount: '40.00',
        accountingDate: '2026-04-01',
      });
    });
    const open = async (asOf?: string) =>
      rowsOf(
        (await aging.report(h.scopeA, query(asOf === undefined ? {} : { asOf }))).report,
        party,
      ).map((r) => r.totalOpen);
    expect(await open()).toEqual(['60.00']);
    // The allocation was written after 25 November in Kathmandu, so that day still owes the full invoice.
    expect(await open('2026-11-25')).toEqual(['100.00']);
    // The invoice is dated 20 November: the day before has nothing.
    expect(await open('2026-11-19')).toEqual([]);
  });

  it('refuses an as-of date after today', async () => {
    const refused = await aging.report(h.scopeA, query({ asOf: '2026-12-26' })).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(BadRequestException);
    expect((refused as BadRequestException).getStatus()).toBe(400);
    expect((refused as BadRequestException).getResponse()).toMatchObject({
      code: 'as_of_in_future',
    });
    const { report } = await aging.report(h.scopeA, query({ asOf: '2026-12-25' }));
    expect(report.asOf).toBe('2026-12-25');
  });

  it('filters by customer, currency and search, and pages the rows', async () => {
    // A name only this test uses, so the rows of the other tests in the entity stay out of the counts.
    const tag = `Paged${randomUUID().slice(0, 6)}`;
    const [p1, p2, p3] = [await customer(), await customer(), await customer()];
    await asSystem((tx) =>
      tx.execute(
        sql`UPDATE app.parties SET legal_name = ${tag} || ' ' || id::text WHERE id IN (${p1}, ${p2}, ${p3})`,
      ),
    );
    const order = await confirmedOrder(p1, '70.00');
    await project(p1, order, 'Rollout');
    await invoice(p1, order, '70.00');
    await invoice(p2, null, '20.00');
    await invoice(p3, null, '30.00');
    await invoice(p1, null, '5.00', { currency: 'USD' });
    const read = async (over: Partial<ArAgingQuery>) => aging.report(h.scopeA, query(over));

    const one = (await read({ customer: p1 })).report;
    expect(new Set(one.rows.map((r) => r.customerId))).toEqual(new Set([p1]));
    expect(one.totals.map((t) => [t.currency, t.totalOpen])).toEqual([
      ['NPR', '70.00'],
      ['USD', '5.00'],
    ]);
    const usd = (await read({ q: tag, currency: 'USD' })).report;
    expect(usd.rows.map((r) => [r.customerId, r.currency])).toEqual([[p1, 'USD']]);
    const rollout = (await read({ groupBy: 'project', q: 'Rollo' })).report;
    expect(rowsOf(rollout, p1).map((r) => [r.projectName, r.totalOpen])).toEqual([
      ['Rollout', '70.00'],
    ]);
    expect(rollout.rows.every((r) => r.projectName === 'Rollout')).toBe(true);
    expect((await read({ q: 'zzzz' })).report.rows).toEqual([]);

    const all = await read({ q: tag });
    const paged = await read({ q: tag, limit: 2, page: 2 });
    expect(all.total).toBe(4);
    expect(paged.total).toBe(4);
    expect(paged.report.rows).toEqual(all.report.rows.slice(2, 4));
    expect(paged.report.totals).toEqual(all.report.totals);
  });

  it('shows another entity nothing', async () => {
    const party = await customer();
    await invoice(party, null, '45.00', { scope: h.scopeB });
    expect(rowsOf((await aging.report(h.scopeA, query())).report, party)).toEqual([]);
    const other = (await aging.report(h.scopeB, query())).report;
    expect(other.rows.map((r) => [r.customerId, r.totalOpen])).toEqual([[party, '45.00']]);
  });

  it('takes today from the Kathmandu clock at the day edge', async () => {
    // 18:20 UTC on the 24th is 00:05 on the 25th in Kathmandu.
    const edge = new AgingService(h.db, allow, () => new Date('2026-12-24T18:20:00Z'));
    expect((await edge.report(h.scopeA, query())).report.asOf).toBe('2026-12-25');
    expect((await edge.report(h.scopeA, query({ asOf: '2026-12-25' }))).report.asOf).toBe(
      '2026-12-25',
    );
  });
});

describe('invoice holds on the aging (C24)', () => {
  it('marks an item whose invoice has an open hold', async () => {
    const party = await customer();
    const order = await confirmedOrder(party, '150.00');
    const held = await invoice(party, order, '100.00');
    await invoice(party, order, '50.00');
    await asSystem((tx) =>
      tx.insert(invoiceHolds).values({
        ...h.scopeA,
        invoiceId: held,
        kind: 'dispute',
        reason: 'Quantity is wrong',
        openedBy: h.users.salesA,
      }),
    );
    const items = await asSystem((tx) =>
      readAgingItems(tx, h.scopeA, { asOf: '2026-12-25', isToday: true, customerId: party }),
    );
    expect(
      items
        .map((i) => [i.openAmount, i.hasOpenHold])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      ['100.00', true],
      ['50.00', false],
    ]);
    const [row] = rowsOf((await aging.report(h.scopeA, query())).report, party);
    expect(row?.hasOpenHold).toBe(true);
  });
});
