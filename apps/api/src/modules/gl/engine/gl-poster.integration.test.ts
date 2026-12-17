// The poster (P7 unit F06) on a real, migrated postgres (Testcontainers, needs Docker): a stored v2 posting event
// becomes one balanced journal of the current generation, or one posting exception and a Finance notice. Run with:
// pnpm --filter @bos/api exec vitest run src/modules/gl/engine/gl-poster.integration.test.ts
//
// Each test uses its own tenant. Events are recorded with LedgerService.recordPosting in withTx (committed), as a
// money command does; the poster then runs in its own transaction, as the worker does.
import { randomUUID } from 'node:crypto';

import type { PostingComponent, PostingEventV2 } from '@bos/contracts';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  glAccountRoles,
  glAccounts,
  journalLines,
  journals,
  postingEvents,
  postingExceptions,
  postingRuleSets,
  postingRules,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { CoreConfig } from '../../../platform/config/config';
import type { Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import {
  type Actor,
  type DbTransaction,
  systemActor,
  type TxScope,
  withTx,
} from '../../../platform/db/tx';
import { UserDirectory } from '../../../platform/authz/user-directory';
import { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { LedgerService } from '../../ledger/ledger.service';
import { lockBooks } from './books-lock';
import { GlPostSweeper } from './gl-post.sweeper';
import { GlPosterService } from './gl-poster.service';
import { JournalBuilder } from './journal-builder';
import { PostingGateRegistry } from './posting-gate.registry';
import { PostingLoaderRegistry } from './posting-loader.registry';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** The first Finance event type that is not as-built and has at least two components. */
const TEST_EVENT = 'finance.vendor_credit_note.posted';
const C1 = 'expense';
const C2 = 'grni_clearing';
const C3 = 'vat_input';
const DATE = '2026-08-17';

let testDb: TestDatabase;
let appPool: Pool;
let watcher: Pool;
let db: Db;
let tenants: TenantRunner;
let loaders: PostingLoaderRegistry;
let gates: PostingGateRegistry;
let poster: GlPosterService;
let sweeper: GlPostSweeper;
let notify: NotifyService;
const ledger = new LedgerService();
const numbering = new NumberingService();
const seed = systemActor('gl-poster-test');

/** Finance members of the scope, read from the role tables the fixtures write. */
class RoleTableDirectory extends UserDirectory {
  resolve(): never {
    throw new Error('not used');
  }
  emailOf(): Promise<string | null> {
    return Promise.resolve(null);
  }
  async userIdsWithRole(
    scope: TxScope,
    role: string,
    q?: Parameters<UserDirectory['userIdsWithRole']>[2],
  ): Promise<string[]> {
    const runner = q ?? db;
    const { rows } = await runner.execute<{ user_id: string }>(sql`
      SELECT ur.user_id FROM app.user_roles ur
      JOIN app.user_entities ue ON ue.tenant_id = ur.tenant_id AND ue.user_id = ur.user_id
      WHERE ur.tenant_id = ${scope.tenantId} AND ue.organization_id = ${scope.organizationId} AND ur.role_key = ${role}
      ORDER BY ur.user_id`);
    return rows.map((r) => r.user_id);
  }
}

interface World {
  scope: TxScope;
  user: Actor;
  finance: string[];
  customer: string;
  openItem: string;
  accounts: { ar: string; revenue: string; vat: string; rounding: string };
}

const seedTx = <T>(w: { scope: TxScope }, fn: Parameters<typeof withTx<T>>[3]): Promise<T> =>
  withTx(db, w.scope, seed, fn);

async function seedBooks(
  w: { scope: TxScope },
  state: 'setup' | 'trial' | 'live' = 'trial',
  generation = 1,
  booksStartDate: string | null = null,
  openedBy: string | null = null,
): Promise<void> {
  await seedTx(w, (tx) =>
    tx.execute(sql`
      INSERT INTO app.gl_books (tenant_id, organization_id, state, current_generation, books_start_date, opened_at,
        opened_by)
      VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${state}, ${generation}, ${booksStartDate},
        ${state === 'live' ? sql`now()` : null}, ${state === 'live' ? openedBy : null})`),
  );
}

async function insertAccount(
  w: { scope: TxScope },
  code: string,
  over: Partial<typeof glAccounts.$inferInsert> = {},
): Promise<string> {
  const [row] = await seedTx(w, (tx) =>
    tx
      .insert(glAccounts)
      .values({
        ...w.scope,
        code,
        name: `Account ${code}`,
        type: 'asset',
        normalSide: 'debit',
        effectiveFrom: '2000-01-01',
        ...over,
      })
      .returning({ id: glAccounts.id }),
  );
  return row!.id;
}

async function setRole(w: { scope: TxScope }, roleKey: string, glAccountId: string): Promise<void> {
  await seedTx(w, (tx) =>
    tx
      .insert(glAccountRoles)
      .values({ ...w.scope, roleKey, glAccountId, effectiveFrom: '2000-01-01' }),
  );
}

/** Accounts 1100 AR control, 4000 Revenue, 2200 VAT output, 9999 Rounding, and their four roles. */
async function seedAccounts(w: { scope: TxScope }): Promise<World['accounts']> {
  const accounts = {
    ar: await insertAccount(w, '1100', { isControl: true }),
    revenue: await insertAccount(w, '4000', { type: 'income', normalSide: 'credit' }),
    vat: await insertAccount(w, '2200', { type: 'liability', normalSide: 'credit' }),
    rounding: await insertAccount(w, '9999', { type: 'expense' }),
  };
  await setRole(w, 'ar_control', accounts.ar);
  await setRole(w, 'revenue_services', accounts.revenue);
  await setRole(w, 'vat_output', accounts.vat);
  await setRole(w, 'rounding', accounts.rounding);
  return accounts;
}

type RuleInput = Omit<
  typeof postingRules.$inferInsert,
  'tenantId' | 'organizationId' | 'ruleSetId' | 'eventType' | 'accountSource'
> & { eventType?: string; accountSource?: 'role' | 'link' | 'fixed' };

const roleRule = (
  componentKey: string,
  lineNo: number,
  side: 'debit' | 'credit',
  roleKey: string,
): RuleInput => ({
  componentKey,
  lineNo,
  side,
  roleKey,
});

/** The test event's rules: c1 debit ar_control, c2 credit revenue_services, c3 credit vat_output. */
const STANDARD_RULES: RuleInput[] = [
  { ...roleRule(C1, 1, 'debit', 'ar_control'), carryDimensions: ['party'] },
  roleRule(C2, 1, 'credit', 'revenue_services'),
  roleRule(C3, 1, 'credit', 'vat_output'),
];

let setVersion = 0;

/** Inserted as draft with its rules, then moved to `status` (the frozen trigger allows that order). */
async function seedRuleSet(
  w: World,
  rules: RuleInput[],
  over: {
    status?: 'draft' | 'active' | 'retired';
    effectiveFrom?: string;
    isExample?: boolean;
  } = {},
): Promise<string> {
  const status = over.status ?? 'active';
  setVersion += 1;
  return seedTx(w, async (tx) => {
    const [set] = await tx
      .insert(postingRuleSets)
      .values({
        ...w.scope,
        version: setVersion,
        isExample: over.isExample ?? false,
        createdBy: w.user.id,
      })
      .returning({ id: postingRuleSets.id });
    if (rules.length > 0) {
      await tx.insert(postingRules).values(
        rules.map((r) => ({
          ...w.scope,
          ruleSetId: set!.id,
          eventType: TEST_EVENT,
          accountSource: 'role' as const,
          ...r,
        })),
      );
    }
    if (status !== 'draft') {
      await tx
        .update(postingRuleSets)
        .set({ status, effectiveFrom: over.effectiveFrom ?? '2000-01-01', activatedAt: new Date() })
        .where(eq(postingRuleSets.id, set!.id));
    }
    return set!.id;
  });
}

async function newWorld(
  books: {
    state?: 'setup' | 'trial' | 'live' | null;
    generation?: number;
    start?: string | null;
  } = {},
): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const finance: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    finance.push(
      (
        await createStaffUser(appPool, {
          tenantId,
          organizationId,
          idpOrgId,
          roleKeys: ['finance'],
        })
      ).userId,
    );
  }
  const user: Actor = {
    kind: 'user',
    id: finance[0]!,
    correlationId: `gl-poster-test:${randomUUID()}`,
  };
  const customer = (await createParty(appPool, { tenantId, organizationId, kind: 'customer' }))
    .partyId;
  const { item } = await withTx(db, scope, user, (tx) =>
    ledger.openItem(tx, scope, user, {
      side: 'receivable',
      direction: 'debit',
      partyId: customer,
      sourceType: 'tax_invoice',
      sourceId: randomUUID(),
      currency: 'NPR',
      amount: '113.00',
      amountNpr: '113.00',
      fxRate: '1',
      accountingDate: DATE,
      documentDate: DATE,
    }),
  );
  const partial = { scope };
  if (books.state !== null) {
    await seedBooks(
      partial,
      books.state ?? 'trial',
      books.generation ?? 1,
      books.start ?? null,
      user.id,
    );
  }
  const accounts = await seedAccounts(partial);
  return { scope, user, finance, customer, openItem: item.id, accounts };
}

function testEvent(
  w: World,
  over: Partial<PostingEventV2> = {},
  amounts = ['113.00', '100.00', '13.00'],
): PostingEventV2 {
  const [a1, a2, a3] = amounts;
  const components: PostingComponent[] = [
    { key: C1, amount: a1!, amountNpr: a1!, dims: { openItemId: w.openItem } },
    { key: C2, amount: a2!, amountNpr: a2! },
    { key: C3, amount: a3!, amountNpr: a3! },
  ];
  return {
    eventType: TEST_EVENT,
    sourceType: 'vendor_credit_note',
    sourceId: randomUUID(),
    accountingDate: DATE,
    documentDate: DATE,
    documentNumber: `VCN-${randomUUID().slice(0, 6)}`,
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'customer', id: w.customer },
    components,
    ...over,
  };
}

/** Records the event as a money command does (user actor, committed); returns the posting event id. */
async function recordV2(w: World, event: PostingEventV2): Promise<string> {
  const { event: row } = await withTx(db, w.scope, w.user, (tx) =>
    ledger.recordPosting(tx, w.scope, w.user, event),
  );
  return row.id;
}

const read = <T>(w: { scope: TxScope }, fn: Parameters<typeof withTx<T>>[3]): Promise<T> =>
  seedTx(w, fn);

async function journalsOf(w: World, eventId: string) {
  return read(w, (tx) =>
    tx
      .select()
      .from(journals)
      .where(and(eq(journals.tenantId, w.scope.tenantId), eq(journals.postingEventId, eventId))),
  );
}

async function linesOf(w: World, journalId: string) {
  return read(w, (tx) =>
    tx
      .select()
      .from(journalLines)
      .where(
        and(eq(journalLines.tenantId, w.scope.tenantId), eq(journalLines.journalId, journalId)),
      )
      .orderBy(asc(journalLines.lineNo)),
  );
}

async function exceptionsOf(w: World, eventId: string) {
  return read(w, (tx) =>
    tx
      .select()
      .from(postingExceptions)
      .where(
        and(
          eq(postingExceptions.tenantId, w.scope.tenantId),
          eq(postingExceptions.postingEventId, eventId),
        ),
      ),
  );
}

async function noticesOf(w: World, dedupeKey: string) {
  return read(w, async (tx) => {
    const { rows } = await tx.execute<{
      user_id: string;
      title: string;
      body: string;
      link: string;
    }>(sql`
      SELECT user_id, title, body, link FROM app.notifications
      WHERE tenant_id = ${w.scope.tenantId} AND dedupe_key = ${dedupeKey} ORDER BY user_id`);
    return rows;
  });
}

async function financeNotices(w: World) {
  return read(w, async (tx) => {
    const { rows } = await tx.execute<{ body: string; dedupe_key: string }>(sql`
      SELECT body, dedupe_key FROM app.notifications
      WHERE tenant_id = ${w.scope.tenantId} AND title = 'A document could not be posted'`);
    return rows;
  });
}

/** A fiscal year 2083/84 and one period of it. */
async function insertPeriod(
  w: World,
  period: {
    name: string;
    start: string;
    end: string;
    status?: 'open' | 'soft_closed' | 'hard_closed';
  },
): Promise<string> {
  return seedTx(w, async (tx) => {
    const { rows: years } = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
      VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, '2083/84', '2026-07-17',
        '2027-07-16')
      RETURNING id`);
    const { rows } = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.fiscal_periods (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name,
        start_date, end_date)
      VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${years[0]!.id}, 1, 2083, 4, ${period.name},
        ${period.start}, ${period.end})
      RETURNING id`);
    return rows[0]!.id;
  });
}

async function setPeriodStatus(w: World, periodId: string, status: 'soft_closed' | 'hard_closed') {
  await seedTx(w, (tx) =>
    tx.execute(sql`
      UPDATE app.fiscal_periods SET status = ${status}, soft_closed_at = now(), soft_closed_by = ${w.user.id},
        hard_closed_at = ${status === 'hard_closed' ? sql`now()` : null},
        hard_closed_by = ${status === 'hard_closed' ? w.user.id : null}
      WHERE id = ${periodId}`),
  );
}

/** A raw bos_app transaction with the tenant set and no audit chain lock (it takes only the locks a test names). */
async function rawTx(w: { scope: TxScope }): Promise<{ client: PoolClient; pid: number }> {
  const client = await appPool.connect();
  await client.query('BEGIN');
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:gl-poster-test'],
    ['bos.correlation_id', `gl-poster-test:${randomUUID()}`],
    ['bos.tenant_id', w.scope.tenantId],
    ['bos.organization_id', w.scope.organizationId],
  ]) {
    await client.query('SELECT set_config($1, $2, true)', [key, value]);
  }
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return { client, pid: rows[0]!.pid };
}

/** Resolves once some session of this database waits on a lock held by `pid`. */
async function waitUntilBlockedBy(pid: number): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    const { rows } = await watcher.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))`,
      [pid],
    );
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`no session is blocked by ${pid}`);
}

/** What the fake invoice_issued loader returns, per tenant: null (source gone) or an event with no components. */
const loaderMode = new Map<string, 'null' | 'empty'>();
/** The fake people gate's first posting date, per tenant; a tenant not listed has no people event posting yet. */
const gateFrom = new Map<string, string | null>();

async function recordV1(w: World): Promise<string> {
  const { event } = await withTx(db, w.scope, w.user, (tx) =>
    ledger.recordEvent(tx, w.scope, w.user, {
      sourceType: 'tax_invoice',
      sourceId: randomUUID(),
      event: 'invoice_issued',
      accountingDate: '2026-04-01',
    }),
  );
  return event.id;
}

/** A v2 event of the people lane, which the fake people gate holds back. */
function peopleEvent(w: World, accountingDate = DATE): PostingEventV2 {
  return {
    eventType: 'people.expense_claim.approved',
    sourceType: 'expense_claim',
    sourceId: randomUUID(),
    accountingDate,
    documentDate: accountingDate,
    currency: 'NPR',
    fxRate: '1',
    components: [{ key: 'expense', amount: '10.00', amountNpr: '10.00' }],
  };
}

async function candidates(w: World): Promise<string[]> {
  return sweeper.candidates(w.scope, seed);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 10 });
  appPool.on('error', () => undefined);
  watcher = new Pool({ connectionString: testDb.appUrl, max: 1 });
  db = drizzle({ client: appPool });
  tenants = new TenantRunner(db);
  loaders = new PostingLoaderRegistry();
  gates = new PostingGateRegistry();
  // The bell path reads neither the config nor the queue.
  notify = new NotifyService(db, {} as CoreConfig, new RoleTableDirectory(), {} as Queue);
  loaders.register({
    eventTypes: ['invoice_issued'],
    load: (_tx, scope, row) =>
      Promise.resolve(
        loaderMode.get(scope.tenantId) === 'empty'
          ? {
              eventType: 'invoice_issued',
              sourceType: row.sourceType,
              sourceId: row.sourceId,
              accountingDate: DATE,
              documentDate: DATE,
              currency: 'NPR',
              fxRate: '1',
              components: [],
            }
          : null,
      ),
  });
  gates.register({
    owner: 'people',
    postsFrom: (_tx, scope) => Promise.resolve(gateFrom.get(scope.tenantId) ?? null),
  });
  poster = new GlPosterService(tenants, new JournalBuilder(), loaders, gates, numbering, notify);
  sweeper = new GlPostSweeper(tenants, poster);
}, 180_000);

afterAll(async () => {
  await watcher?.end();
  await appPool?.end();
  await testDb?.drop();
});

describe('an event becomes one journal', () => {
  it('a registered v2 event with rules becomes one balanced journal in the current generation', async () => {
    const w = await newWorld();
    const setId = await seedRuleSet(w, STANDARD_RULES);
    const eventId = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, eventId)).toBe('posted');

    const [journal, ...more] = await journalsOf(w, eventId);
    expect(more).toEqual([]);
    expect(journal).toMatchObject({
      generation: 1,
      journalType: 'system',
      ruleSetId: setId,
      number: null,
      totalNpr: '113.00',
      accountingDate: DATE,
      revision: 1,
    });
    const lines = await linesOf(w, journal!.id);
    expect(lines.map((l) => [l.componentKey, l.glAccountId, l.debitNpr, l.creditNpr])).toEqual([
      [C1, w.accounts.ar, '113.00', '0.00'],
      [C2, w.accounts.revenue, '0.00', '100.00'],
      [C3, w.accounts.vat, '0.00', '13.00'],
    ]);
    expect(lines[0]).toMatchObject({ customerPartyId: w.customer, openItemId: w.openItem });
    expect(lines[1]).toMatchObject({ customerPartyId: null, openItemId: null });
  });
});

describe('no rule becomes one exception', () => {
  it('an event with no rule becomes one open exception and one finance notice; the command is unaffected', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES.slice(0, 2));
    const eventId = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, eventId)).toBe('exception');

    const [x, ...more] = await exceptionsOf(w, eventId);
    expect(more).toEqual([]);
    expect(x).toMatchObject({
      status: 'open',
      code: 'NO_RULE',
      attempts: 1,
      detail: { eventType: TEST_EVENT, componentKey: C3 },
    });
    const notices = await noticesOf(w, `gl.exception:${x!.id}`);
    expect(notices.map((n) => n.user_id)).toEqual([...w.finance].sort());
    for (const n of notices) {
      expect(n).toMatchObject({
        title: 'A document could not be posted',
        link: '/accounting/exceptions',
      });
      expect(n.body).toContain(`: No posting rule covers ${C3} on `);
    }
    const stored = await read(w, (tx) =>
      tx.select({ id: postingEvents.id }).from(postingEvents).where(eq(postingEvents.id, eventId)),
    );
    expect(stored).toHaveLength(1);
    expect(await journalsOf(w, eventId)).toEqual([]);

    expect(await poster.postOne(w.scope, eventId)).toBe('exception');
    expect((await exceptionsOf(w, eventId))[0]?.attempts).toBe(2);
    expect(await financeNotices(w)).toHaveLength(2);
  });

  it('a later rule set posts the event and resolves the exception', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES.slice(0, 2));
    const eventId = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, eventId)).toBe('exception');
    expect(await candidates(w)).toEqual([]);

    await seedRuleSet(w, STANDARD_RULES, { effectiveFrom: '2001-01-01' });
    expect(await candidates(w)).toEqual([eventId]);
    expect(await poster.postOne(w.scope, eventId)).toBe('posted');
    const [x] = await exceptionsOf(w, eventId);
    expect(x?.status).toBe('resolved');
    expect(x?.resolvedAt).not.toBeNull();
  });
});

describe('replay posts once', () => {
  it('a second postOne and a parallel postOne write no second journal', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES);
    const eventId = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, eventId)).toBe('posted');
    expect(await poster.postOne(w.scope, eventId)).toBe('skipped');
    expect(
      await Promise.all([poster.postOne(w.scope, eventId), poster.postOne(w.scope, eventId)]),
    ).toEqual(['skipped', 'skipped']);
    expect(await journalsOf(w, eventId)).toHaveLength(1);

    const fresh = await recordV2(w, testEvent(w));
    const results = await Promise.all([
      poster.postOne(w.scope, fresh),
      poster.postOne(w.scope, fresh),
    ]);
    expect([...results].sort()).toEqual(['posted', 'skipped']);
    expect(await journalsOf(w, fresh)).toHaveLength(1);
  });
});

describe('accounts, rounding and balance', () => {
  it('a difference within tolerance posts a rounding line; beyond it is UNBALANCED', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES);
    const within = await recordV2(w, testEvent(w, {}, ['113.03', '100.00', '13.00']));
    expect(await poster.postOne(w.scope, within)).toBe('posted');
    const [journal] = await journalsOf(w, within);
    expect(journal?.totalNpr).toBe('113.03');
    const lines = await linesOf(w, journal!.id);
    expect(lines.at(-1)).toMatchObject({
      glAccountId: w.accounts.rounding,
      componentKey: 'rounding',
      amount: '0.00',
      debitNpr: '0.00',
      creditNpr: '0.03',
    });

    const beyond = await recordV2(w, testEvent(w, {}, ['113.10', '100.00', '13.00']));
    expect(await poster.postOne(w.scope, beyond)).toBe('exception');
    expect((await exceptionsOf(w, beyond))[0]).toMatchObject({
      code: 'UNBALANCED',
      detail: { eventType: TEST_EVENT, differenceNpr: '0.10' },
    });
  });

  it('a role with no account, a missing link and a retired account are NO_ACCOUNT', async () => {
    const noRole = await newWorld();
    await seedRuleSet(noRole, [
      ...STANDARD_RULES.slice(0, 2),
      roleRule(C3, 1, 'credit', 'vat_input'),
    ]);
    const e1 = await recordV2(noRole, testEvent(noRole));
    expect(await poster.postOne(noRole.scope, e1)).toBe('exception');
    expect((await exceptionsOf(noRole, e1))[0]?.detail).toMatchObject({
      componentKey: C3,
      roleKey: 'vat_input',
    });

    const noLink = await newWorld();
    await seedRuleSet(noLink, [
      ...STANDARD_RULES.slice(0, 2),
      { componentKey: C3, lineNo: 1, side: 'credit', accountSource: 'link', linkPurpose: 'bank' },
    ]);
    const bank = randomUUID();
    const linked = testEvent(noLink);
    linked.components[2] = {
      ...linked.components[2]!,
      link: { ownerType: 'company_bank_account', ownerId: bank },
    };
    const e2 = await recordV2(noLink, linked);
    expect(await poster.postOne(noLink.scope, e2)).toBe('exception');
    expect((await exceptionsOf(noLink, e2))[0]?.detail).toMatchObject({
      componentKey: C3,
      linkPurpose: 'bank',
      ownerType: 'company_bank_account',
      ownerId: bank,
    });

    const retired = await newWorld();
    const old = await insertAccount(retired, '2300', {
      type: 'liability',
      normalSide: 'credit',
      status: 'retired',
      retiredAt: new Date(),
    });
    await seedRuleSet(retired, [
      ...STANDARD_RULES.slice(0, 2),
      { componentKey: C3, lineNo: 1, side: 'credit', accountSource: 'fixed', glAccountId: old },
    ]);
    const e3 = await recordV2(retired, testEvent(retired));
    expect(await poster.postOne(retired.scope, e3)).toBe('exception');
    expect((await exceptionsOf(retired, e3))[0]?.detail).toMatchObject({
      componentKey: C3,
      glAccountId: old,
    });
  });
});

const PAYOUT = 'finance.employee_payout.confirmed';

describe('reversals', () => {
  it('a reversal event posts the original journal with sides swapped, once', async () => {
    const w = await newWorld();
    await seedRuleSet(w, [
      { ...roleRule('reimbursement', 1, 'debit', 'ar_control'), eventType: PAYOUT },
      { ...roleRule('reimbursement', 2, 'credit', 'revenue_services'), eventType: PAYOUT },
    ]);
    const payoutId = randomUUID();
    const original: PostingEventV2 = {
      eventType: PAYOUT,
      sourceType: 'employee_payout',
      sourceId: payoutId,
      accountingDate: DATE,
      documentDate: DATE,
      currency: 'NPR',
      fxRate: '1',
      components: [{ key: 'reimbursement', amount: '1500.00', amountNpr: '1500.00' }],
    };
    const originalId = await recordV2(w, original);
    expect(await poster.postOne(w.scope, originalId)).toBe('posted');
    const [first] = await journalsOf(w, originalId);

    const reversalId = await recordV2(w, {
      ...original,
      eventType: 'finance.employee_payout.reversed',
      accountingDate: '2026-08-20',
      documentDate: '2026-08-20',
      components: [],
      reverses: { sourceType: 'employee_payout', sourceId: payoutId, eventType: PAYOUT },
    });
    expect(await poster.postOne(w.scope, reversalId)).toBe('posted');
    const [reversal] = await journalsOf(w, reversalId);
    expect(reversal).toMatchObject({
      journalType: 'reversal',
      reversesJournalId: first!.id,
      accountingDate: '2026-08-20',
      totalNpr: '1500.00',
    });
    const before = await linesOf(w, first!.id);
    const after = await linesOf(w, reversal!.id);
    expect(after.map((l) => [l.glAccountId, l.debitNpr, l.creditNpr])).toEqual(
      before.map((l) => [l.glAccountId, l.creditNpr, l.debitNpr]),
    );
    expect(await poster.postOne(w.scope, reversalId)).toBe('skipped');

    const unposted = await newWorld();
    await seedRuleSet(unposted, []);
    const orphanSource = randomUUID();
    await recordV2(unposted, { ...original, sourceId: orphanSource });
    const orphan = await recordV2(unposted, {
      ...original,
      sourceId: orphanSource,
      eventType: 'finance.employee_payout.reversed',
      components: [],
      reverses: { sourceType: 'employee_payout', sourceId: orphanSource, eventType: PAYOUT },
    });
    expect(await poster.postOne(unposted.scope, orphan)).toBe('exception');
    const [x] = await exceptionsOf(unposted, orphan);
    expect(x?.code).toBe('SOURCE_MISSING');
    expect(x?.detail.originalEventId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('reversals keep the original currency', () => {
  it("a reversal copies each original line's currency, rate and amount", async () => {
    const w = await newWorld();
    await seedRuleSet(w, [
      { ...roleRule('reimbursement', 1, 'debit', 'ar_control'), eventType: PAYOUT },
      { ...roleRule('reimbursement', 2, 'credit', 'revenue_services'), eventType: PAYOUT },
    ]);
    const payoutId = randomUUID();
    const original: PostingEventV2 = {
      eventType: PAYOUT,
      sourceType: 'employee_payout',
      sourceId: payoutId,
      accountingDate: DATE,
      documentDate: DATE,
      currency: 'USD',
      fxRate: '130',
      fxSource: 'NRB',
      fxDate: DATE,
      components: [{ key: 'reimbursement', amount: '10.00', amountNpr: '1300.00' }],
    };
    const originalId = await recordV2(w, original);
    expect(await poster.postOne(w.scope, originalId)).toBe('posted');
    const reversalId = await recordV2(w, {
      ...original,
      eventType: 'finance.employee_payout.reversed',
      currency: 'NPR',
      fxRate: '1',
      fxSource: null,
      fxDate: null,
      components: [],
      reverses: { sourceType: 'employee_payout', sourceId: payoutId, eventType: PAYOUT },
    });
    expect(await poster.postOne(w.scope, reversalId)).toBe('posted');
    const [first] = await journalsOf(w, originalId);
    const [reversal] = await journalsOf(w, reversalId);
    const before = await linesOf(w, first!.id);
    const after = await linesOf(w, reversal!.id);
    expect(before[0]).toMatchObject({ currency: 'USD', amount: '10.00' });
    expect(after.map((l) => [l.currency, l.fxRate, l.amount, l.debitNpr, l.creditNpr])).toEqual(
      before.map((l) => [l.currency, l.fxRate, l.amount, l.creditNpr, l.debitNpr]),
    );
  });
});

describe('reversals through a retired account', () => {
  it('a reversal through an account retired since the original is NO_ACCOUNT, not a failed insert', async () => {
    const w = await newWorld();
    await seedRuleSet(w, [
      { ...roleRule('reimbursement', 1, 'debit', 'ar_control'), eventType: PAYOUT },
      { ...roleRule('reimbursement', 2, 'credit', 'revenue_services'), eventType: PAYOUT },
    ]);
    const payoutId = randomUUID();
    const original: PostingEventV2 = {
      eventType: PAYOUT,
      sourceType: 'employee_payout',
      sourceId: payoutId,
      accountingDate: DATE,
      documentDate: DATE,
      currency: 'NPR',
      fxRate: '1',
      components: [{ key: 'reimbursement', amount: '1500.00', amountNpr: '1500.00' }],
    };
    const originalId = await recordV2(w, original);
    expect(await poster.postOne(w.scope, originalId)).toBe('posted');
    await seedTx(w, (tx) =>
      tx
        .update(glAccounts)
        .set({ status: 'retired', retiredAt: new Date() })
        .where(eq(glAccounts.id, w.accounts.revenue)),
    );
    const reversalId = await recordV2(w, {
      ...original,
      eventType: 'finance.employee_payout.reversed',
      accountingDate: '2026-08-20',
      documentDate: '2026-08-20',
      components: [],
      reverses: { sourceType: 'employee_payout', sourceId: payoutId, eventType: PAYOUT },
    });
    expect(await poster.postOne(w.scope, reversalId)).toBe('exception');
    expect(await journalsOf(w, reversalId)).toEqual([]);
    const [x, ...more] = await exceptionsOf(w, reversalId);
    expect(more).toEqual([]);
    expect(x).toMatchObject({
      status: 'open',
      code: 'NO_ACCOUNT',
      detail: { glAccountId: w.accounts.revenue },
    });
  });
});

describe('nothing to post closes an open exception', () => {
  it('an event whose source comes back with no components turns its open exception into the ignored one', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES);
    loaderMode.set(w.scope.tenantId, 'null');
    const eventId = await recordV1(w);
    expect(await poster.postOne(w.scope, eventId)).toBe('exception');

    loaderMode.set(w.scope.tenantId, 'empty');
    expect(await poster.postOne(w.scope, eventId)).toBe('skipped');
    const [x, ...more] = await exceptionsOf(w, eventId);
    expect(more).toEqual([]);
    expect(x).toMatchObject({
      status: 'ignored_with_reason',
      code: 'NO_RULE',
      detail: { eventType: 'invoice_issued', nothingToPost: 'true' },
    });
    expect(x?.resolvedAt).not.toBeNull();
  });
});

const BHADRA = { name: 'Bhadra 2083', start: '2026-08-17', end: '2026-09-16' };

describe('closed period, live numbers and example rules', () => {
  it('an event dated in a closed period is PERIOD_CLOSED, hard-closed or soft-closed', async () => {
    const hard = await newWorld();
    await seedRuleSet(hard, STANDARD_RULES);
    const hardPeriod = await insertPeriod(hard, BHADRA);
    const e1 = await recordV2(hard, testEvent(hard));
    await setPeriodStatus(hard, hardPeriod, 'hard_closed');
    expect(await poster.postOne(hard.scope, e1)).toBe('exception');
    expect((await exceptionsOf(hard, e1))[0]).toMatchObject({
      code: 'PERIOD_CLOSED',
      detail: { eventType: TEST_EVENT, periodName: 'Bhadra 2083', accountingDate: DATE },
    });
    expect(await journalsOf(hard, e1)).toEqual([]);

    const soft = await newWorld();
    await seedRuleSet(soft, STANDARD_RULES);
    const softPeriod = await insertPeriod(soft, BHADRA);
    const e2 = await recordV2(soft, testEvent(soft));
    await setPeriodStatus(soft, softPeriod, 'soft_closed');
    // The system poster refuses a soft-closed period as well, whatever ambient user grants allow (F05 AC4).
    expect(await poster.postOne(soft.scope, e2)).toBe('exception');
    expect((await exceptionsOf(soft, e2))[0]).toMatchObject({
      code: 'PERIOD_CLOSED',
      detail: { eventType: TEST_EVENT, periodName: 'Bhadra 2083', accountingDate: DATE },
    });
    expect(await journalsOf(soft, e2)).toEqual([]);
    // The refusal moves no date: the event keeps the accounting date the money command froze.
    const [stored] = await read(soft, (tx) =>
      tx
        .select({ accountingDate: postingEvents.accountingDate })
        .from(postingEvents)
        .where(eq(postingEvents.id, e2)),
    );
    expect(stored?.accountingDate).toBe(DATE);
  });

  it('live books number journals JV in order; trial books do not', async () => {
    const w = await newWorld({ state: 'live' });
    await seedRuleSet(w, STANDARD_RULES);
    await insertPeriod(w, BHADRA);
    const e1 = await recordV2(w, testEvent(w));
    const e2 = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, e1)).toBe('posted');
    expect(await poster.postOne(w.scope, e2)).toBe('posted');
    const [j1] = await journalsOf(w, e1);
    const [j2] = await journalsOf(w, e2);
    expect(j1?.number).toMatch(/^JV-.+-00001$/);
    expect(j2?.number).toBe(j1?.number?.replace(/00001$/, '00002'));
    expect(j1?.fiscalYear).toBe(j2?.fiscalYear);
    expect([j1?.seq, j2?.seq]).toEqual([1, 2]);

    const trial = await newWorld();
    await seedRuleSet(trial, STANDARD_RULES);
    const e3 = await recordV2(trial, testEvent(trial));
    expect(await poster.postOne(trial.scope, e3)).toBe('posted');
    expect((await journalsOf(trial, e3))[0]).toMatchObject({
      number: null,
      seq: null,
      fiscalYear: null,
    });
  });

  it('live books refuse an example rule set', async () => {
    const w = await newWorld({ state: 'live' });
    const setId = await seedRuleSet(w, STANDARD_RULES, { isExample: true });
    await insertPeriod(w, BHADRA);
    const e1 = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, e1)).toBe('exception');
    expect((await exceptionsOf(w, e1))[0]).toMatchObject({
      code: 'EXAMPLE_CONFIG',
      detail: { eventType: TEST_EVENT, ruleSetId: setId },
    });
  });
});

describe('an entity with periods needs a covering period', () => {
  it.each(['trial', 'live'] as const)(
    'an event no period covers becomes PERIOD_NOT_SET_UP once the entity has a period, on %s books',
    async (state) => {
      const w = await newWorld({ state, start: '2026-07-17' });
      await seedRuleSet(w, STANDARD_RULES);
      const eventId = await recordV2(w, testEvent(w));
      await insertPeriod(w, { name: 'Shrawan 2083', start: '2026-07-17', end: '2026-08-16' });
      expect(await poster.postOne(w.scope, eventId)).toBe('exception');
      const [x, ...more] = await exceptionsOf(w, eventId);
      expect(more).toEqual([]);
      expect(x).toMatchObject({
        status: 'open',
        code: 'PERIOD_NOT_SET_UP',
        detail: { eventType: TEST_EVENT, accountingDate: DATE },
      });
      expect(await journalsOf(w, eventId)).toEqual([]);
      const notices = await financeNotices(w);
      expect(notices.length).toBeGreaterThan(0);
      for (const n of notices)
        expect(n.body.endsWith('No accounting period covers 2026-08-17')).toBe(true);
    },
  );
});

describe('an entity with no period posts without one', () => {
  it.each(['trial', 'live'] as const)(
    'an entity with no period posts an event with no period, %s books included',
    async (state) => {
      const w = await newWorld({ state });
      await seedRuleSet(w, STANDARD_RULES);
      const eventId = await recordV2(w, testEvent(w));
      expect(await poster.postOne(w.scope, eventId)).toBe('posted');
      const [journal] = await journalsOf(w, eventId);
      expect(journal?.fiscalPeriodId).toBeNull();
      if (state === 'trial') expect(journal?.number).toBeNull();
    },
  );
});

describe('events the poster skips', () => {
  it('setup books, dates before books start, a closed gate, an as-built event without a loader', async () => {
    const expectSkipped = async (w: World, eventId: string) => {
      expect(await poster.postOne(w.scope, eventId)).toBe('skipped');
      expect(await journalsOf(w, eventId)).toEqual([]);
      expect(await exceptionsOf(w, eventId)).toEqual([]);
    };

    const setup = await newWorld({ state: 'setup', generation: 0 });
    await seedRuleSet(setup, STANDARD_RULES);
    await expectSkipped(setup, await recordV2(setup, testEvent(setup)));

    const noBooks = await newWorld({ state: null });
    await seedRuleSet(noBooks, STANDARD_RULES);
    await expectSkipped(noBooks, await recordV2(noBooks, testEvent(noBooks)));

    const early = await newWorld({ start: '2026-09-01' });
    await seedRuleSet(early, STANDARD_RULES);
    await expectSkipped(early, await recordV2(early, testEvent(early)));

    const gated = await newWorld();
    await seedRuleSet(gated, STANDARD_RULES);
    await expectSkipped(gated, await recordV2(gated, peopleEvent(gated)));
    gateFrom.set(gated.scope.tenantId, '2026-09-01');
    await expectSkipped(gated, await recordV2(gated, peopleEvent(gated)));

    const asBuilt = await newWorld();
    await seedRuleSet(asBuilt, STANDARD_RULES);
    const { event } = await withTx(db, asBuilt.scope, asBuilt.user, (tx) =>
      ledger.recordEvent(tx, asBuilt.scope, asBuilt.user, {
        sourceType: 'payment',
        sourceId: randomUUID(),
        event: 'payment_verified',
        accountingDate: '2026-04-01',
      }),
    );
    await expectSkipped(asBuilt, event.id);
  });

  it('a loader that returns null is SOURCE_MISSING; one that returns no components posts nothing and is never picked again', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES);
    loaderMode.set(w.scope.tenantId, 'null');
    const gone = await recordV1(w);
    expect(await poster.postOne(w.scope, gone)).toBe('exception');
    expect((await exceptionsOf(w, gone))[0]).toMatchObject({
      code: 'SOURCE_MISSING',
      detail: { eventType: 'invoice_issued' },
    });

    loaderMode.set(w.scope.tenantId, 'empty');
    const offset = await recordV1(w);
    const noticesBefore = (await financeNotices(w)).length;
    expect(await poster.postOne(w.scope, offset)).toBe('skipped');
    const [x, ...more] = await exceptionsOf(w, offset);
    expect(more).toEqual([]);
    expect(x).toMatchObject({
      status: 'ignored_with_reason',
      code: 'NO_RULE',
      detail: { eventType: 'invoice_issued', nothingToPost: 'true' },
      reason: 'Nothing to post: this event moves no ledger amount',
    });
    expect(x?.resolvedAt).not.toBeNull();
    expect(await journalsOf(w, offset)).toEqual([]);
    expect(await financeNotices(w)).toHaveLength(noticesBefore);
    expect(await candidates(w)).not.toContain(offset);
    expect(await poster.postOne(w.scope, offset)).toBe('skipped');
  });
});

const AUDIT_LOCK = sql`SELECT pg_advisory_xact_lock(hashtextextended('audit.chain:' || current_setting('bos.tenant_id'), 0))`;

describe('the books lock and late commits', () => {
  it('postOne waits while another transaction holds the books row exclusively', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES);
    const eventId = await recordV2(w, testEvent(w));

    // B holds only the books row (no audit chain lock, no audited write), so the poster waits on that row.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let holderPid = 0;
    const holding = new Promise<void>((held) => {
      void withTx(
        db,
        w.scope,
        seed,
        async (tx) => {
          await lockBooks(tx, w.scope, 'exclusive');
          const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
          holderPid = rows[0]!.pid;
          held();
          await released;
        },
        { audit: 'lazy' },
      );
    });
    await holding;

    let settled = false;
    const posting = poster.postOne(w.scope, eventId).finally(() => (settled = true));
    await waitUntilBlockedBy(holderPid);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled).toBe(false);
    release();
    expect(await posting).toBe('posted');
  });

  it('an event whose transaction commits after a later event was posted is still posted once', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES);

    // A starts first, so its created_at (transaction start) is the earlier one, but writes only after B is posted.
    let goOn!: () => void;
    const mayWrite = new Promise<void>((resolve) => (goOn = resolve));
    let started!: () => void;
    const aStarted = new Promise<void>((resolve) => (started = resolve));
    const lateEvent = testEvent(w);
    const a = withTx(
      db,
      w.scope,
      w.user,
      async (tx) => {
        await tx.execute(sql`SELECT now()`);
        started();
        await mayWrite;
        await tx.execute(AUDIT_LOCK);
        return (await ledger.recordPosting(tx, w.scope, w.user, lateEvent)).event.id;
      },
      { audit: 'lazy' },
    );
    await aStarted;
    const second = await recordV2(w, testEvent(w));

    const firstSweep = await candidates(w);
    expect(firstSweep).toEqual([second]);
    for (const id of firstSweep) expect(await poster.postOne(w.scope, id)).toBe('posted');

    goOn();
    const first = await a;
    const [times] = await read(w, async (tx) => {
      const { rows } = await tx.execute<{ earlier: boolean }>(sql`
        SELECT (SELECT created_at FROM app.posting_events WHERE id = ${first})
             < (SELECT created_at FROM app.posting_events WHERE id = ${second}) AS earlier`);
      return rows;
    });
    expect(times?.earlier).toBe(true);

    const secondSweep = await candidates(w);
    expect(secondSweep).toEqual([first]);
    for (const id of secondSweep) expect(await poster.postOne(w.scope, id)).toBe('posted');
    expect(await candidates(w)).toEqual([]);
    expect(await journalsOf(w, first)).toHaveLength(1);
    expect(await journalsOf(w, second)).toHaveLength(1);
  });

  it('with the live books the journal number is taken after the period lock', async () => {
    const w = await newWorld({ state: 'live' });
    await seedRuleSet(w, STANDARD_RULES);
    const periodId = await insertPeriod(w, BHADRA);
    const eventId = await recordV2(w, testEvent(w));
    // Creates this fiscal year's JV counter (and uses number 1), so the probe below has a row to lock.
    await withTx(db, w.scope, seed, (tx) =>
      numbering.issue(tx, 'JV', new Date(`${DATE}T00:00:00+05:45`)),
    );

    const b = await rawTx(w);
    try {
      await b.client.query('SELECT id FROM app.fiscal_periods WHERE id = $1 FOR UPDATE', [
        periodId,
      ]);
      const posting = poster.postOne(w.scope, eventId);
      void posting.catch(() => undefined);
      await waitUntilBlockedBy(b.pid);

      const c = await rawTx(w);
      try {
        const { rows } = await c.client.query(
          `SELECT id FROM app.number_series WHERE tenant_id = $1 AND organization_id = $2 AND key = 'JV'
            FOR UPDATE NOWAIT`,
          [w.scope.tenantId, w.scope.organizationId],
        );
        expect(rows).toHaveLength(1);
      } finally {
        await c.client.query('ROLLBACK');
        c.client.release();
      }

      await b.client.query('ROLLBACK');
      expect(await posting).toBe('posted');
      expect((await journalsOf(w, eventId))[0]?.number).toMatch(/-00002$/);
    } finally {
      b.client.release();
    }
  });
});

describe('unposted count', () => {
  it('counts events with no journal in the current generation, inside the range, outside closed gates', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES);
    const posted = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, posted)).toBe('posted');
    gateFrom.set(w.scope.tenantId, '2026-05-01');
    await recordV2(w, peopleEvent(w, '2026-04-20'));
    loaderMode.set(w.scope.tenantId, 'empty');
    const ignored = await recordV1(w);
    expect(await poster.postOne(w.scope, ignored)).toBe('skipped');
    await recordV2(w, testEvent(w));

    const count = (range?: { from: string; to: string }) =>
      read(w, (tx) => poster.unpostedCount(tx, w.scope, range));
    expect(await count()).toBe(1);
    expect(await count({ from: '2026-08-01', to: '2026-08-31' })).toBe(1);
    expect(await count({ from: '2026-09-01', to: '2026-09-30' })).toBe(0);
  });
});

describe('rule set in force on a date', () => {
  it('an older retired set still posts events dated before the newer set starts', async () => {
    const w = await newWorld();
    const set1 = await seedRuleSet(w, STANDARD_RULES, { effectiveFrom: '2000-01-01' });
    await seedTx(w, (tx) =>
      tx
        .update(postingRuleSets)
        .set({ status: 'retired', retiredAt: new Date() })
        .where(eq(postingRuleSets.id, set1)),
    );
    const set2 = await seedRuleSet(w, STANDARD_RULES, { effectiveFrom: '2026-08-01' });
    const july = await recordV2(
      w,
      testEvent(w, { accountingDate: '2026-07-20', documentDate: '2026-07-20' }),
    );
    const august = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, july)).toBe('posted');
    expect(await poster.postOne(w.scope, august)).toBe('posted');
    expect((await journalsOf(w, july))[0]?.ruleSetId).toBe(set1);
    expect((await journalsOf(w, august))[0]?.ruleSetId).toBe(set2);
  });
});

describe('database refusals become one exception', () => {
  it('a carried project of no row of this entity is POSTING_REFUSED_BY_DATABASE, once, with a notice', async () => {
    const w = await newWorld();
    await seedRuleSet(w, [
      STANDARD_RULES[0]!,
      { ...roleRule(C2, 1, 'credit', 'revenue_services'), carryDimensions: ['projectId'] },
      STANDARD_RULES[2]!,
    ]);
    const event = testEvent(w);
    event.components[1] = { ...event.components[1]!, dims: { projectId: randomUUID() } };
    const eventId = await recordV2(w, event);
    expect(await poster.postOne(w.scope, eventId)).toBe('exception');
    expect(await journalsOf(w, eventId)).toEqual([]);
    const [x, ...more] = await exceptionsOf(w, eventId);
    expect(more).toEqual([]);
    expect(x).toMatchObject({
      status: 'open',
      code: 'POSTING_REFUSED_BY_DATABASE',
      detail: { sqlState: '23503', constraint: 'journal_lines_project_fk' },
    });
    expect(await noticesOf(w, `gl.exception:${x!.id}`)).toHaveLength(w.finance.length);
    expect(await poster.postOne(w.scope, eventId)).toBe('exception');
    expect((await exceptionsOf(w, eventId))[0]?.attempts).toBe(2);
  });

  it("a journal total past the column's size is POSTING_REFUSED_BY_DATABASE", async () => {
    const w = await newWorld();
    const both = (key: string): RuleInput[] => [
      roleRule(key, 1, 'debit', 'revenue_services'),
      roleRule(key, 2, 'credit', 'vat_output'),
    ];
    await seedRuleSet(w, [...both(C1), ...both(C2), ...both(C3)]);
    const big = '6000000000000000.00';
    const event = testEvent(w, {}, [big, big, '13.00']);
    event.components[0] = { key: C1, amount: big, amountNpr: big };
    const eventId = await recordV2(w, event);
    expect(await poster.postOne(w.scope, eventId)).toBe('exception');
    expect(await journalsOf(w, eventId)).toEqual([]);
    expect((await exceptionsOf(w, eventId))[0]).toMatchObject({
      code: 'POSTING_REFUSED_BY_DATABASE',
      detail: { sqlState: '22003' },
    });
  });
});

describe('a reviewed rule set retries its exceptions', () => {
  it('clearing is_example on the set in force makes an EXAMPLE_CONFIG event a sweep candidate again', async () => {
    const w = await newWorld({ state: 'live' });
    await insertPeriod(w, BHADRA);
    const setId = await seedRuleSet(w, STANDARD_RULES, { isExample: true });
    const eventId = await recordV2(w, testEvent(w));
    expect(await poster.postOne(w.scope, eventId)).toBe('exception');
    expect((await exceptionsOf(w, eventId))[0]?.code).toBe('EXAMPLE_CONFIG');
    expect(await candidates(w)).not.toContain(eventId);

    await seedTx(w, (tx) =>
      tx
        .update(postingRuleSets)
        .set({ isExample: false, updatedAt: new Date() })
        .where(eq(postingRuleSets.id, setId)),
    );
    expect(await candidates(w)).toContain(eventId);
  });
});

/** SQLSTATE and constraint of a pg error, also when drizzle wraps it. */
function pgErrorOf(error: unknown): { code: unknown; constraint: unknown } | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const e = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof e.code === 'string') return { code: e.code, constraint: e.constraint };
    current = e.cause;
  }
  return undefined;
}

/** A builder whose first line is off, as an engine bug would make it: only the deferred J1 check catches it. */
class UnbalancingBuilder extends JournalBuilder {
  override async build(
    ...args: Parameters<JournalBuilder['build']>
  ): ReturnType<JournalBuilder['build']> {
    const built = await super.build(...args);
    if ('nothingToPost' in built || !built.ok) return built;
    const [first, ...rest] = built.lines;
    return { ...built, lines: [{ ...first!, amountNpr: '1.00' }, ...rest] };
  }
}

describe('an engine fault stays a worker error', () => {
  it('a journal the deferred balance check refuses at commit fails postOne and records no exception', async () => {
    const w = await newWorld();
    await seedRuleSet(w, STANDARD_RULES);
    const eventId = await recordV2(w, testEvent(w));
    const faulty = new GlPosterService(
      tenants,
      new UnbalancingBuilder(),
      loaders,
      gates,
      numbering,
      notify,
    );
    const error = await faulty.postOne(w.scope, eventId).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(pgErrorOf(error)).toEqual({ code: '23514', constraint: 'journal_lines_balanced_check' });
    expect(await journalsOf(w, eventId)).toEqual([]);
    expect(await exceptionsOf(w, eventId)).toEqual([]);
  });
});

describe('a late refusal keeps a newer diagnosis', () => {
  async function refusedEvent(w: World): Promise<string> {
    await seedRuleSet(w, [
      STANDARD_RULES[0]!,
      { ...roleRule(C2, 1, 'credit', 'revenue_services'), carryDimensions: ['projectId'] },
      STANDARD_RULES[2]!,
    ]);
    const event = testEvent(w);
    event.components[1] = { ...event.components[1]!, dims: { projectId: randomUUID() } };
    return recordV2(w, event);
  }

  it('a refusal replaces a diagnosis the attempt saw under the event lock, however late it is dated', async () => {
    const w = await newWorld();
    const eventId = await refusedEvent(w);
    // An earlier poster's diagnosis, dated after this attempt starts but written before it took the event lock.
    await seedTx(w, (tx) =>
      tx.insert(postingExceptions).values({
        ...w.scope,
        postingEventId: eventId,
        generation: 1,
        code: 'PERIOD_CLOSED',
        detail: { periodName: 'Bhadra 2083' },
        updatedAt: new Date(Date.now() + 60 * 60_000),
      }),
    );
    expect(await poster.postOne(w.scope, eventId)).toBe('exception');
    const [x, ...more] = await exceptionsOf(w, eventId);
    expect(more).toEqual([]);
    expect(x).toMatchObject({ code: 'POSTING_REFUSED_BY_DATABASE', attempts: 2 });
  });

  it('a diagnosis written between the rollback and the recording stays as it is', async () => {
    const w = await newWorld();
    const eventId = await refusedEvent(w);
    const target = poster as unknown as {
      refusedInTx: (tx: DbTransaction, ...rest: unknown[]) => Promise<string>;
    };
    const original = target.refusedInTx.bind(poster);
    const spy = vi.spyOn(target, 'refusedInTx').mockImplementationOnce(async (tx, ...rest) => {
      // Another poster's diagnosis lands after this attempt rolled back.
      await tx.insert(postingExceptions).values({
        ...w.scope,
        postingEventId: eventId,
        generation: 1,
        code: 'PERIOD_CLOSED',
        detail: { periodName: 'Bhadra 2083' },
      });
      return original(tx, ...rest);
    });
    try {
      expect(await poster.postOne(w.scope, eventId)).toBe('exception');
    } finally {
      spy.mockRestore();
    }
    const [x, ...more] = await exceptionsOf(w, eventId);
    expect(more).toEqual([]);
    expect(x).toMatchObject({
      code: 'PERIOD_CLOSED',
      attempts: 1,
      detail: { periodName: 'Bhadra 2083' },
    });
  });
});

describe('year end journals', () => {
  const YEAR_END_DATE = '2027-07-16';
  const YEAR_CLOSE_RULES: RuleInput[] = [
    {
      eventType: 'finance.year.closed',
      componentKey: 'income_close',
      lineNo: 1,
      side: 'debit',
      accountSource: 'link',
      linkPurpose: 'self',
    },
    {
      eventType: 'finance.year.closed',
      componentKey: 'income_close',
      lineNo: 2,
      side: 'credit',
      roleKey: 'retained_earnings',
    },
    {
      eventType: 'finance.year.closed',
      componentKey: 'expense_close',
      lineNo: 1,
      side: 'debit',
      roleKey: 'retained_earnings',
    },
    {
      eventType: 'finance.year.closed',
      componentKey: 'expense_close',
      lineNo: 2,
      side: 'credit',
      accountSource: 'link',
      linkPurpose: 'self',
    },
  ];

  async function yearEndSetup() {
    const w = await newWorld();
    await seedRuleSet(w, [...STANDARD_RULES, ...YEAR_CLOSE_RULES]);
    const income = await insertAccount(w, '4100', { type: 'income', normalSide: 'credit' });
    const retained = await insertAccount(w, '3100', { type: 'equity', normalSide: 'credit' });
    await setRole(w, 'retained_earnings', retained);
    const periodId = await insertPeriod(w, {
      name: 'Asar 2083',
      start: '2027-06-17',
      end: YEAR_END_DATE,
    });
    const yearId = await seedTx(w, async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        SELECT id FROM app.fiscal_years
        WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}`);
      return rows[0]!.id;
    });
    const closeId = randomUUID();
    await seedTx(w, (tx) =>
      tx.execute(sql`
        INSERT INTO app.fiscal_year_closes (id, tenant_id, organization_id, fiscal_year_id, revision, closed_by)
        VALUES (${closeId}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${yearId}, 1, ${w.user.id})`),
    );
    return { w, income, retained, periodId, yearId, closeId };
  }

  function closeEvent(income: string, closeId: string): PostingEventV2 {
    return {
      eventType: 'finance.year.closed',
      sourceType: 'fiscal_year_close',
      sourceId: closeId,
      accountingDate: YEAR_END_DATE,
      documentDate: YEAR_END_DATE,
      documentNumber: 'Year close 2083/84',
      currency: 'NPR',
      fxRate: '1',
      components: [
        {
          key: 'income_close',
          amount: '500.00',
          amountNpr: '500.00',
          link: { ownerType: 'gl_account', ownerId: income },
        },
      ],
    };
  }

  it('a year close event posts into a hard-closed month as a closing journal and sets the year closing journal', async () => {
    const { w, income, retained, periodId, yearId, closeId } = await yearEndSetup();
    const eventId = await recordV2(w, closeEvent(income, closeId));
    await setPeriodStatus(w, periodId, 'hard_closed');

    expect(await poster.postOne(w.scope, eventId)).toBe('posted');
    const [journal] = await journalsOf(w, eventId);
    expect(journal?.journalType).toBe('closing');
    expect(journal?.reversesJournalId).toBeNull();
    const lines = await linesOf(w, journal!.id);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ glAccountId: income, debitNpr: '500.00', creditNpr: '0.00' });
    expect(lines[1]).toMatchObject({
      glAccountId: retained,
      debitNpr: '0.00',
      creditNpr: '500.00',
    });
    const closing = await seedTx(w, async (tx) => {
      const { rows } = await tx.execute<{ closing_journal_id: string | null }>(sql`
        SELECT closing_journal_id FROM app.fiscal_years WHERE id = ${yearId}`);
      return rows[0]?.closing_journal_id ?? null;
    });
    expect(closing).toBe(journal!.id);
  });

  it('the year reopen event posts the swapped lines as a closing journal', async () => {
    const { w, income, retained, periodId, closeId } = await yearEndSetup();
    const ordinary = await recordV2(
      w,
      testEvent(w, { accountingDate: YEAR_END_DATE, documentDate: YEAR_END_DATE }),
    );
    const closedId = await recordV2(w, closeEvent(income, closeId));
    await setPeriodStatus(w, periodId, 'hard_closed');
    expect(await poster.postOne(w.scope, closedId)).toBe('posted');
    const [closedJournal] = await journalsOf(w, closedId);
    const closedLines = await linesOf(w, closedJournal!.id);

    const reopenId = await recordV2(w, {
      eventType: 'finance.year.reopened',
      sourceType: 'fiscal_year_close',
      sourceId: closeId,
      accountingDate: YEAR_END_DATE,
      documentDate: YEAR_END_DATE,
      documentNumber: 'Year reopen 2083/84',
      currency: 'NPR',
      fxRate: '1',
      components: [],
      reverses: {
        sourceType: 'fiscal_year_close',
        sourceId: closeId,
        eventType: 'finance.year.closed',
      },
    });
    expect(await poster.postOne(w.scope, reopenId)).toBe('posted');
    const [reopenJournal] = await journalsOf(w, reopenId);
    expect(reopenJournal?.journalType).toBe('closing');
    expect(reopenJournal?.reversesJournalId).toBeNull();
    const reopenLines = await linesOf(w, reopenJournal!.id);
    expect(reopenLines).toHaveLength(2);
    for (const line of reopenLines) {
      const original = closedLines.find((l) => l.glAccountId === line.glAccountId);
      expect(original).toBeDefined();
      expect(line.debitNpr).toBe(original!.creditNpr);
      expect(line.creditNpr).toBe(original!.debitNpr);
    }
    expect(reopenLines.map((l) => l.glAccountId).sort()).toEqual([income, retained].sort());

    expect(await poster.postOne(w.scope, ordinary)).toBe('exception');
    expect((await exceptionsOf(w, ordinary))[0]).toMatchObject({ code: 'PERIOD_CLOSED' });
  });
});
