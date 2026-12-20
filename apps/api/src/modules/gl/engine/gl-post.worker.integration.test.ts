// The poster's queue worker (P7 unit F06) on a real, migrated postgres (Testcontainers, needs Docker): a gl.post.one
// job posts the named event; a gl.post.sweep job posts the events of every entity of every tenant, leaves setup
// books alone, takes at most 200 events per entity oldest first, and is not starved by events postOne skips. Run with:
// pnpm --filter @bos/api exec vitest run src/modules/gl/engine/gl-post.worker.integration.test.ts
//
// Each test uses its own tenant. A sweep visits every tenant of the database, so a test reads only its own rows.
import { randomUUID } from 'node:crypto';

import type { PostingEventV2 } from '@bos/contracts';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  glAccountRoles,
  glAccounts,
  invoices,
  journalLines,
  journals,
  postingEvents,
  postingExceptions,
  postingRuleSets,
  postingRules,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { CoreConfig } from '../../../platform/config/config';
import type { Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { type Actor, systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { UserDirectory } from '../../../platform/authz/user-directory';
import { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { LedgerService } from '../../ledger/ledger.service';
import { GlPostSweeper } from './gl-post.sweeper';
import { GlPosterService } from './gl-poster.service';
import { JournalBuilder } from './journal-builder';
import { PostingGateRegistry } from './posting-gate.registry';
import { PostingLoaderRegistry, type PostingLoader } from './posting-loader.registry';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

/** The first Finance event type that is not as-built and has at least two components. */
const TEST_EVENT = 'finance.vendor_credit_note.posted';
const DATE = '2026-08-17';
/** The date regression's fixed days: the books start after the legacy sources, the finance gate after that. */
const BOOKS_START = '2026-07-01';
const GATE_FROM = '2026-08-15';

let testDb: TestDatabase;
let appPool: Pool;
let systemPool: Pool;
let db: Db;
let tenants: TenantRunner;
let notify: NotifyService;
let sweeper: GlPostSweeper;
const ledger = new LedgerService();
const seed = systemActor('gl-post-worker-test');

/** The worker never notices anyone here: every event has its rules. */
class NoDirectory extends UserDirectory {
  resolve(): never {
    throw new Error('not used');
  }
  emailOf(): Promise<string | null> {
    return Promise.resolve(null);
  }
  userIdsWithRole(): Promise<string[]> {
    return Promise.resolve([]);
  }
}

interface Entity {
  scope: TxScope;
  user: Actor;
}

const seedTx = <T>(e: { scope: TxScope }, fn: Parameters<typeof withTx<T>>[3]): Promise<T> =>
  withTx(db, e.scope, seed, fn);

/** Books, three accounts with their roles, and an active rule set for the test event. */
async function setUpLedger(
  e: Entity,
  state: 'setup' | 'trial',
  booksStartDate: string | null = null,
): Promise<void> {
  await seedTx(e, async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.gl_books (tenant_id, organization_id, state, current_generation, books_start_date)
      VALUES (${e.scope.tenantId}, ${e.scope.organizationId}, ${state}, 1, ${booksStartDate})`);
    const roles: [string, string, 'asset' | 'income' | 'liability', 'debit' | 'credit'][] = [
      ['1100', 'ar_control', 'asset', 'debit'],
      ['4000', 'revenue_services', 'income', 'credit'],
      ['2200', 'vat_output', 'liability', 'credit'],
    ];
    for (const [code, roleKey, type, normalSide] of roles) {
      const [account] = await tx
        .insert(glAccounts)
        .values({
          ...e.scope,
          code,
          name: `Account ${code}`,
          type,
          normalSide,
          effectiveFrom: '2000-01-01',
        })
        .returning({ id: glAccounts.id });
      await tx
        .insert(glAccountRoles)
        .values({ ...e.scope, roleKey, glAccountId: account!.id, effectiveFrom: '2000-01-01' });
    }
    const [set] = await tx
      .insert(postingRuleSets)
      .values({ ...e.scope, version: 1, isExample: false, createdBy: e.user.id })
      .returning({ id: postingRuleSets.id });
    const rule = (componentKey: string, side: 'debit' | 'credit', roleKey: string) => ({
      ...e.scope,
      ruleSetId: set!.id,
      eventType: TEST_EVENT,
      componentKey,
      lineNo: 1,
      side,
      accountSource: 'role' as const,
      roleKey,
    });
    await tx
      .insert(postingRules)
      .values([
        rule('expense', 'debit', 'ar_control'),
        rule('grni_clearing', 'credit', 'revenue_services'),
        rule('vat_input', 'credit', 'vat_output'),
      ]);
    await tx
      .update(postingRuleSets)
      .set({ status: 'active', effectiveFrom: '2000-01-01', activatedAt: new Date() })
      .where(eq(postingRuleSets.id, set!.id));
  });
}

async function staff(scope: TxScope, idpOrgId: string): Promise<Actor> {
  const { userId } = await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['finance'] });
  return { kind: 'user', id: userId, correlationId: `gl-post-worker-test:${randomUUID()}` };
}

/** A tenant's default entity with books in `state`, optionally starting on `booksStartDate`. */
async function newEntity(
  state: 'setup' | 'trial' = 'trial',
  booksStartDate: string | null = null,
): Promise<Entity & { idpOrgId: string }> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const e = { scope, user: await staff(scope, idpOrgId), idpOrgId };
  await setUpLedger(e, state, booksStartDate);
  return e;
}

/** A second, non-default entity of the same tenant, with trial books. */
async function secondEntity(first: Entity & { idpOrgId: string }): Promise<Entity> {
  const id = randomUUID();
  await seedTx(first, (tx) =>
    tx.execute(sql`
      INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
      VALUES (${id}, ${first.scope.tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`),
  );
  const scope = { tenantId: first.scope.tenantId, organizationId: id };
  const e = { scope, user: await staff(scope, first.idpOrgId) };
  await setUpLedger(e, 'trial');
  return e;
}

async function recordV2(e: Entity, accountingDate = DATE): Promise<string> {
  const event: PostingEventV2 = {
    eventType: TEST_EVENT,
    sourceType: 'vendor_credit_note',
    sourceId: randomUUID(),
    accountingDate,
    documentDate: accountingDate,
    currency: 'NPR',
    fxRate: '1',
    components: [
      { key: 'expense', amount: '113.00', amountNpr: '113.00' },
      { key: 'grni_clearing', amount: '100.00', amountNpr: '100.00' },
      { key: 'vat_input', amount: '13.00', amountNpr: '13.00' },
    ],
  };
  const { event: row } = await withTx(db, e.scope, e.user, (tx) =>
    ledger.recordPosting(tx, e.scope, e.user, event),
  );
  return row.id;
}

/** An as-built v1 event; no loader is registered in this file's shared poster, so it skips it. */
async function recordV1(e: Entity): Promise<string> {
  const { event } = await withTx(db, e.scope, e.user, (tx) =>
    ledger.recordEvent(tx, e.scope, e.user, {
      sourceType: 'tax_invoice',
      sourceId: randomUUID(),
      event: 'invoice_issued',
      accountingDate: '2026-04-01',
    }),
  );
  return event.id;
}

/** An as-built event with its creation instant (and optional stored accounting date) fixed at insert. */
async function recordV1At(
  e: Entity,
  sourceId: string,
  createdAt: string,
  accountingDate: string | null = null,
): Promise<string> {
  const [row] = await seedTx(e, (tx) =>
    tx
      .insert(postingEvents)
      .values({
        ...e.scope,
        sourceType: 'tax_invoice',
        sourceId,
        event: 'invoice_issued',
        accountingDate,
        createdAt: new Date(createdAt),
      })
      .returning({ id: postingEvents.id }),
  );
  return row!.id;
}

let invoiceSeq = 0;

/** A customer row for the issued invoices (the party the invoice points at), as the VAT register test seeds one. */
async function customerFor(e: Entity): Promise<string> {
  const { partyId } = await createParty(appPool, { tenantId: e.scope.tenantId, kind: 'customer' });
  await seedTx(e, async (tx) => {
    await tx.execute(sql`
      UPDATE app.parties
         SET legal_name = 'Himal Traders',
             address_line = 'Thamel 4', address_city = 'Kathmandu'
       WHERE id = ${partyId}::uuid AND tenant_id = ${e.scope.tenantId}::uuid`);
    await tx.execute(sql`
      INSERT INTO app.customers (id, tenant_id)
      VALUES (${partyId}::uuid, ${e.scope.tenantId}::uuid)`);
  });
  return partyId;
}

/** An issued invoice written the way the app writes one: a draft row, then one UPDATE that issues it. */
async function issueInvoiceRow(e: Entity, customerId: string, issueDate: string): Promise<string> {
  const n = (invoiceSeq += 1);
  return seedTx(e, async (tx) => {
    const inserted = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.invoices
        (tenant_id, organization_id, kind, customer_party_id, manual_reason, currency, subtotal,
         discount_amount, taxable_vat_amount, exempt_amount, zero_rated_amount, tax_amount, total, due_date)
      VALUES (${e.scope.tenantId}::uuid, ${e.scope.organizationId}::uuid, 'tax_invoice', ${customerId}::uuid,
              'integration test', 'NPR', '100.00', 0, '100.00', '0.00', '0.00', '0.00', '100.00', '2027-12-31')
      RETURNING id`);
    const id = inserted.rows[0]!.id;
    await tx.execute(sql`
      UPDATE app.invoices
         SET status = 'issued', number = ${`INV-D-${String(n).padStart(5, '0')}`}, seq = ${n},
             fiscal_year = '2083/84', issue_date = ${issueDate}::date, issue_date_bs = '2083-07-20',
             issued_at = now(), fx_rate = 1, amount_npr = 100.00,
             seller_snapshot = '{"legalName":"Techrida"}'::jsonb,
             buyer_snapshot = '{"legalName":"Himal Traders"}'::jsonb,
             content_hash = decode(repeat('ab', 32), 'hex')
       WHERE id = ${id}::uuid`);
    return id;
  });
}

/** The active rule set the date regression's one-component invoice event posts under. */
async function seedInvoiceRules(e: Entity): Promise<void> {
  await seedTx(e, async (tx) => {
    const [set] = await tx
      .insert(postingRuleSets)
      .values({ ...e.scope, version: 2, isExample: false, createdBy: e.user.id })
      .returning({ id: postingRuleSets.id });
    const rule = (lineNo: number, side: 'debit' | 'credit', roleKey: string) => ({
      ...e.scope,
      ruleSetId: set!.id,
      eventType: 'invoice_issued',
      componentKey: 'goods_net',
      lineNo,
      side,
      accountSource: 'role' as const,
      roleKey,
    });
    await tx
      .insert(postingRules)
      .values([rule(1, 'debit', 'ar_control'), rule(2, 'credit', 'revenue_services')]);
    await tx
      .update(postingRuleSets)
      .set({ status: 'active', effectiveFrom: '2000-01-02', activatedAt: new Date() })
      .where(eq(postingRuleSets.id, set!.id));
  });
}

/**
 * The date regression's loader: it reads the business date of a real issued invoice row, and offers the same read
 * as SQL over the posting-event alias `pe` for the sweep, scoped to the supplied tenant and organization.
 */
const invoiceSourceLoader: PostingLoader = {
  eventTypes: ['invoice_issued'],
  async load(tx, scope, row) {
    const [invoice] = await tx
      .select({ issueDate: invoices.issueDate })
      .from(invoices)
      .where(
        and(
          eq(invoices.tenantId, scope.tenantId),
          eq(invoices.organizationId, scope.organizationId),
          eq(invoices.id, row.sourceId),
        ),
      );
    if (invoice?.issueDate == null) return null;
    return {
      eventType: 'invoice_issued',
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      accountingDate: row.accountingDate ?? invoice.issueDate,
      documentDate: invoice.issueDate,
      currency: 'NPR',
      fxRate: '1',
      components: [{ key: 'goods_net', amount: '100.00', amountNpr: '100.00' }],
    };
  },
  accountingDateSql: (scope) => sql`(SELECT i.issue_date FROM app.invoices i
    WHERE i.tenant_id = ${scope.tenantId} AND i.organization_id = ${scope.organizationId}
      AND i.id = pe.source_id)`,
};

/** The ids of `eventIds` that have a journal. */
async function posted(e: Entity, eventIds: string[]): Promise<string[]> {
  const rows = await seedTx(e, (tx) =>
    tx
      .select({ id: journals.postingEventId })
      .from(journals)
      .where(
        and(
          eq(journals.tenantId, e.scope.tenantId),
          eq(journals.organizationId, e.scope.organizationId),
          inArray(journals.postingEventId, eventIds),
        ),
      ),
  );
  return rows.map((r) => r.id);
}

async function exceptionCount(e: Entity): Promise<number> {
  const rows = await seedTx(e, (tx) =>
    tx
      .select({ id: postingExceptions.id })
      .from(postingExceptions)
      .where(eq(postingExceptions.tenantId, e.scope.tenantId)),
  );
  return rows.length;
}

const sweep = () => sweeper.process({ name: 'gl.post.sweep' } as never);

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 10 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  // forEachTenant lists tenants on SYSTEM_DB, as the API wires it: under row-level security bos_app sees none (X-T06).
  tenants = new TenantRunner(db, drizzle({ client: systemPool }));
  notify = new NotifyService(db, {} as CoreConfig, new NoDirectory(), {} as Queue);
  const poster = new GlPosterService(
    tenants,
    new JournalBuilder(),
    new PostingLoaderRegistry(),
    new PostingGateRegistry(),
    new NumberingService(),
    notify,
  );
  sweeper = new GlPostSweeper(tenants, poster);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await systemPool?.end();
  await testDb?.drop();
});

describe('the worker posts by job and by sweep', () => {
  it('a gl.post.one job posts the named event', async () => {
    const e = await newEntity();
    const eventId = await recordV2(e);
    await sweeper.process({
      name: 'gl.post.one',
      data: { ...e.scope, postingEventId: eventId },
    } as never);
    expect(await posted(e, [eventId])).toEqual([eventId]);
  });

  it('a sweep posts events of every entity of the tenant', async () => {
    const a = await newEntity();
    const b = await secondEntity(a);
    const inA = await recordV2(a);
    const inB = await recordV2(b);
    await sweep();
    expect(await posted(a, [inA])).toEqual([inA]);
    expect(await posted(b, [inB])).toEqual([inB]);
  });

  it('a sweep leaves an entity in setup alone', async () => {
    const e = await newEntity('setup');
    const eventId = await recordV2(e);
    await sweep();
    expect(await posted(e, [eventId])).toEqual([]);
    expect(await exceptionCount(e)).toBe(0);
  });

  it('a sweep takes at most 200 events per entity, oldest first', async () => {
    const e = await newEntity();
    const ids: string[] = [];
    for (let i = 0; i < 201; i += 1) ids.push(await recordV2(e));
    await sweep();
    const done = new Set(await posted(e, ids));
    expect(done.size).toBe(200);
    expect(done.has(ids[200]!)).toBe(false);
  });

  it('events postOne skips do not take the sweep batch', async () => {
    const e = await newEntity();
    for (let i = 0; i < 200; i += 1) await recordV1(e);
    // Dated after the v1 events (dated today), so it sorts behind all 200 of them.
    const late = await recordV2(e, '2030-01-01');
    await sweep();
    expect(await posted(e, [late])).toEqual([late]);
  });

  it('the sweep dates a loaded event by its source business date, before the limit and in the counts', async () => {
    const e = await newEntity('trial', BOOKS_START);
    const customer = await customerFor(e);
    await seedInvoiceRules(e);

    // 201 legacy invoices issued before the books start, their events created after it.
    const legacy: string[] = [];
    for (let i = 0; i < 201; i += 1) {
      const source = await issueInvoiceRow(e, customer, '2026-06-15');
      legacy.push(await recordV1At(e, source, '2026-08-20T12:00:00+05:45'));
    }

    const control = await recordV1At(
      e,
      await issueInvoiceRow(e, customer, '2026-08-16'),
      '2026-08-25T12:00:00+05:45',
    );
    // Inverse mismatch: created before the books start, issued after it.
    const inverse = await recordV1At(
      e,
      await issueInvoiceRow(e, customer, '2026-08-17'),
      '2026-06-20T12:00:00+05:45',
    );
    // An explicit accounting date wins over the source row in both directions.
    const later = await recordV1At(
      e,
      await issueInvoiceRow(e, customer, '2026-06-16'),
      '2026-08-25T13:00:00+05:45',
      '2026-08-18',
    );
    const early = await recordV1At(
      e,
      await issueInvoiceRow(e, customer, '2026-08-19'),
      '2026-08-25T14:00:00+05:45',
      '2026-06-17',
    );
    // After the books start and before the finance gate: its source date, not its creation day, holds it back.
    const gated = await recordV1At(
      e,
      await issueInvoiceRow(e, customer, '2026-08-10'),
      '2026-08-24T12:00:00+05:45',
    );
    // Its source row is gone, so the loader returns null and the poster must still report SOURCE_MISSING.
    const missing = await recordV1At(e, randomUUID(), '2026-08-26T12:00:00+05:45');

    const loaders = new PostingLoaderRegistry();
    loaders.register(invoiceSourceLoader);
    const gates = new PostingGateRegistry();
    gates.register({ owner: 'finance', postsFrom: () => Promise.resolve(GATE_FROM) });
    const poster = new GlPosterService(
      tenants,
      new JournalBuilder(),
      loaders,
      gates,
      new NumberingService(),
      notify,
    );
    const dateSweeper = new GlPostSweeper(tenants, poster);
    const batch = await dateSweeper.candidates(e.scope, seed);

    // Filtered and ordered by the business date before the 200-event limit: the 201 legacy events and the gated
    // event take no slot, and the inverse mismatch is not lost to its creation day.
    expect(batch).toEqual([control, inverse, later, missing]);

    const count = (range?: { from: string; to: string }) =>
      seedTx(e, (tx) => poster.unpostedCount(tx, e.scope, range));
    expect(await count({ from: '2026-08-16', to: '2026-08-18' })).toBe(3);
    expect(await count()).toBe(4);

    // The batch the sweep would run for this entity, without touching other tests' tenants.
    for (const id of batch) await poster.postOne(e.scope, id);
    expect((await posted(e, [control, inverse, later])).sort()).toEqual(
      [control, inverse, later].sort(),
    );
    expect(await posted(e, [early, gated, missing])).toEqual([]);
    expect(await posted(e, legacy)).toEqual([]);
    const [exception] = await seedTx(e, (tx) =>
      tx
        .select({ code: postingExceptions.code })
        .from(postingExceptions)
        .where(
          and(
            eq(postingExceptions.tenantId, e.scope.tenantId),
            eq(postingExceptions.postingEventId, missing),
          ),
        ),
    );
    expect(exception?.code).toBe('SOURCE_MISSING');
  });

  it('retries a deferred reversal after its parent posts, without letting absent parents fill the batch', async () => {
    const e = await newEntity();
    await seedTx(e, (tx) =>
      tx.execute(sql`
        INSERT INTO app.posting_events
          (tenant_id, organization_id, source_type, source_id, event, schema_version, accounting_date, created_at)
        SELECT ${e.scope.tenantId}::uuid, ${e.scope.organizationId}::uuid, 'vendor_credit_note',
               gen_random_uuid(), ${TEST_EVENT}, 2, ${DATE}::date, '2020-01-01T00:00:00Z'::timestamptz
          FROM generate_series(1, 200)`),
    );
    await seedTx(e, (tx) =>
      tx.execute(sql`
        INSERT INTO app.posting_exceptions
          (tenant_id, organization_id, posting_event_id, generation, code, detail, status)
        SELECT pe.tenant_id, pe.organization_id, pe.id, 1, 'SOURCE_MISSING',
               jsonb_build_object('eventType', pe.event, 'originalEventId', 'missing'), 'open'
          FROM app.posting_events pe
         WHERE pe.tenant_id = ${e.scope.tenantId}::uuid
           AND pe.organization_id = ${e.scope.organizationId}::uuid
           AND pe.created_at = '2020-01-01T00:00:00Z'::timestamptz`),
    );

    const poster = new GlPosterService(
      tenants,
      new JournalBuilder(),
      new PostingLoaderRegistry(),
      new PostingGateRegistry(),
      new NumberingService(),
      notify,
    );
    const parent = await recordV2(e);
    expect(await poster.postOne(e.scope, parent)).toBe('posted');
    const [parentJournal] = await seedTx(e, (tx) =>
      tx.select({ id: journals.id }).from(journals).where(eq(journals.postingEventId, parent)),
    );
    const accounts = await seedTx(e, (tx) =>
      tx
        .select({ id: glAccounts.id })
        .from(glAccounts)
        .where(eq(glAccounts.organizationId, e.scope.organizationId))
        .limit(2),
    );
    const mirror = await recordV2(e);
    await seedTx(e, async (tx) => {
      const [journal] = await tx
        .insert(journals)
        .values({
          ...e.scope,
          generation: 1,
          postingEventId: mirror,
          accountingDate: DATE,
          documentDate: DATE,
          journalType: 'reversal',
          reversesJournalId: parentJournal!.id,
          sourceType: 'vendor_credit_note',
          sourceId: (
            await tx
              .select({ sourceId: postingEvents.sourceId })
              .from(postingEvents)
              .where(eq(postingEvents.id, mirror))
          )[0]!.sourceId,
          totalNpr: '10.00',
        })
        .returning({ id: journals.id });
      await tx.insert(journalLines).values([
        {
          ...e.scope,
          journalId: journal!.id,
          lineNo: 1,
          glAccountId: accounts[0]!.id,
          debitNpr: '10.00',
          creditNpr: '0',
          currency: 'NPR',
          amount: '10.00',
          fxRate: '1',
          accountingDate: DATE,
          generation: 1,
        },
        {
          ...e.scope,
          journalId: journal!.id,
          lineNo: 2,
          glAccountId: accounts[1]!.id,
          debitNpr: '0',
          creditNpr: '10.00',
          currency: 'NPR',
          amount: '10.00',
          fxRate: '1',
          accountingDate: DATE,
          generation: 1,
        },
      ]);
    });

    const foreign = await recordV2(e);
    const absent = await recordV2(e);
    const mirrorChild = await recordV2(e);
    const foreignChild = await recordV2(e);
    const child = await recordV2(e);
    const waiting = async (eventId: string, originalEventId: string) =>
      seedTx(e, (tx) =>
        tx.insert(postingExceptions).values({
          ...e.scope,
          postingEventId: eventId,
          generation: 1,
          code: 'SOURCE_MISSING',
          detail: { eventType: TEST_EVENT, originalEventId },
          status: 'open',
        }),
      );
    await waiting(mirrorChild, mirror);
    await waiting(foreign, 'missing');
    await waiting(foreignChild, foreign);
    await waiting(absent, 'missing');
    await waiting(child, parent);
    const [foreignEvent] = await seedTx(e, (tx) =>
      tx
        .select({ sourceId: postingEvents.sourceId })
        .from(postingEvents)
        .where(eq(postingEvents.id, foreign)),
    );
    await seedTx(e, async (tx) => {
      const [journal] = await tx
        .insert(journals)
        .values({
          ...e.scope,
          generation: 2,
          postingEventId: foreign,
          accountingDate: DATE,
          documentDate: DATE,
          journalType: 'system',
          sourceType: 'vendor_credit_note',
          sourceId: foreignEvent!.sourceId,
          totalNpr: '10.00',
        })
        .returning({ id: journals.id });
      await tx.insert(journalLines).values([
        {
          ...e.scope,
          journalId: journal!.id,
          lineNo: 1,
          glAccountId: accounts[0]!.id,
          debitNpr: '10.00',
          creditNpr: '0',
          currency: 'NPR',
          amount: '10.00',
          fxRate: '1',
          accountingDate: DATE,
          generation: 2,
        },
        {
          ...e.scope,
          journalId: journal!.id,
          lineNo: 2,
          glAccountId: accounts[1]!.id,
          debitNpr: '0',
          creditNpr: '10.00',
          currency: 'NPR',
          amount: '10.00',
          fxRate: '1',
          accountingDate: DATE,
          generation: 2,
        },
      ]);
    });

    expect(await sweeper.candidates(e.scope, seed)).toEqual([child]);
  });
});
