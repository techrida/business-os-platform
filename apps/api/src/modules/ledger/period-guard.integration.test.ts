// Integration test of PeriodGuard.resolve (P7 unit F05) on a real postgres:16-alpine (Testcontainers, needs Docker).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/ledger/period-guard.integration.test.ts
//
// Real: every migration as bos_owner, every query as bos_app (the period and books checks, the audit triggers), the
// fiscal tables F01 added, and a request store bound as the tenancy interceptor binds it, so currentPrincipal()
// answers as it does inside a request. Every row lock the guard takes is observed from an independent connection with
// FOR UPDATE NOWAIT, so nothing waits on the wall clock.
//
// Before the F05 edit of period-guard.ts, G2 and G4 fail: F01 reads the period without a lock and grants nobody the
// soft-closed exception. G1, G3, G5, G6, G7, G8 and G9 already pass and must keep passing. K1 (a hard close waits for
// money in flight) needs the periods module of F05, so it belongs to the later integration slice.
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createStaffUser,
  createTenantWithEntity,
  fiscalPeriods,
  fiscalYears,
  glBooks,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { bsPeriodsOf, bsYearRange } from '@bos/locale';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { type Actor, type TxScope, systemActor, withTx } from '../../platform/db/tx';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { LedgerError } from './ledger-error';
import { type PeriodDecision, PeriodGuard, type PeriodGuardOptions } from './period-guard';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
const guard = new PeriodGuard();
const seedingActor = systemActor('period-guard-test');

interface World {
  scope: TxScope;
  idpOrgId: string;
  /** An accountant holds no `gl.period.post_soft_closed`. */
  accountantUserId: string;
  /** Finance holds `gl.period.post_soft_closed` by default (financeP7FinanceGrants). */
  financeUserId: string;
  /** A second finance user, for a grant that belongs to someone other than the actor. */
  otherFinanceUserId: string;
}

/** Each test uses its own tenant, so no test sees another's rows. */
async function newWorld(): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const staff = { tenantId, organizationId, idpOrgId };
  const finance = await createStaffUser(appPool, { ...staff, roleKeys: ['finance'] });
  const accountant = await createStaffUser(appPool, { ...staff, roleKeys: ['accountant'] });
  const otherFinance = await createStaffUser(appPool, { ...staff, roleKeys: ['finance'] });
  return {
    scope: { tenantId, organizationId },
    idpOrgId,
    accountantUserId: accountant.userId,
    financeUserId: finance.userId,
    otherFinanceUserId: otherFinance.userId,
  };
}

interface SeededPeriod {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
}

/** One fiscal year (2082/83 by default) and its twelve periods, from the real `bsPeriodsOf`. */
async function seedYear(w: World, label = '2082/83'): Promise<SeededPeriod[]> {
  const range = bsYearRange(label);
  const months = bsPeriodsOf(label);
  return withTx(db, w.scope, seedingActor, async (tx) => {
    const [year] = await tx
      .insert(fiscalYears)
      .values({ ...w.scope, label, startDate: range.start, endDate: range.end })
      .returning({ id: fiscalYears.id });
    if (year === undefined) throw new Error('seedYear: the fiscal year was not inserted');
    return await tx
      .insert(fiscalPeriods)
      .values(
        months.map((m) => ({
          ...w.scope,
          fiscalYearId: year.id,
          periodNo: m.periodNo,
          bsYear: m.bsYear,
          bsMonth: m.bsMonth,
          name: m.name,
          startDate: m.start,
          endDate: m.end,
        })),
      )
      .returning({
        id: fiscalPeriods.id,
        name: fiscalPeriods.name,
        startDate: fiscalPeriods.startDate,
        endDate: fiscalPeriods.endDate,
      });
  });
}

/** The period at `index`, or a failure that names the seed problem. */
function month(periods: readonly SeededPeriod[], index: number): SeededPeriod {
  const period = periods[index];
  if (period === undefined) throw new Error(`seedYear returned no month ${index + 1}`);
  return period;
}

/** Closes the period covering `date`, with the columns the table's checks require. */
async function setPeriod(
  w: World,
  date: string,
  status: 'soft_closed' | 'hard_closed',
): Promise<void> {
  const closedAt = new Date();
  const hard = status === 'hard_closed';
  const fields = {
    status,
    softClosedAt: closedAt,
    softClosedBy: w.financeUserId,
    hardClosedAt: hard ? closedAt : null,
    hardClosedBy: hard ? w.financeUserId : null,
  };
  await withTx(db, w.scope, seedingActor, async (tx) => {
    const changed = await tx
      .update(fiscalPeriods)
      .set(fields)
      .where(
        and(
          eq(fiscalPeriods.tenantId, w.scope.tenantId),
          eq(fiscalPeriods.organizationId, w.scope.organizationId),
          lte(fiscalPeriods.startDate, date),
          gte(fiscalPeriods.endDate, date),
        ),
      )
      .returning({ id: fiscalPeriods.id });
    if (changed.length !== 1) {
      throw new Error(`setPeriod: ${changed.length} periods cover ${date}`);
    }
  });
}

/** The entity's late-date policy: an upsert, so it works with or without a gl_books row. */
async function setPolicy(w: World, lateDatePolicy: 'refuse' | 'first_open_period'): Promise<void> {
  await withTx(db, w.scope, seedingActor, async (tx) => {
    await tx
      .insert(glBooks)
      .values({ ...w.scope, lateDatePolicy })
      .onConflictDoUpdate({
        target: [glBooks.tenantId, glBooks.organizationId],
        set: { lateDatePolicy },
      });
  });
}

/** The entity's gl_books row in `state`; live books also get an opener (gl_books_live_check). */
async function setBooks(
  w: World,
  state: 'setup' | 'trial' | 'live',
  booksStartDate: string,
): Promise<void> {
  await withTx(db, w.scope, seedingActor, async (tx) => {
    await tx.insert(glBooks).values({
      ...w.scope,
      state,
      booksStartDate,
      ...(state === 'live' ? { openedAt: new Date(), openedBy: w.financeUserId } : {}),
    });
  });
}

/** The principal the tenancy interceptor would bind for a staff user of `role`. */
function principalFor(
  w: World,
  userId: string,
  role: RoleKey,
  organizationId: string = w.scope.organizationId,
  tenantId: string = w.scope.tenantId,
): Principal {
  return {
    userId,
    zitadelUserId: `zitadel-${userId}`,
    tenantId,
    organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: w.idpOrgId,
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>,
  };
}

/** Runs `fn` inside the request store of `p`, exactly as an authenticated HTTP request sees it. */
function asUser<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore(`it-period-guard-${randomUUID()}`, () => {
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

function userActor(userId: string): Actor {
  return { kind: 'user', id: userId, correlationId: `it-period-guard-${randomUUID()}` };
}

function resolveAs(
  w: World,
  actor: Actor,
  accountingDate: string,
  options?: PeriodGuardOptions,
): Promise<PeriodDecision> {
  return withTx(db, w.scope, actor, (tx) =>
    guard.resolve(tx, w.scope, actor, accountingDate, options),
  );
}

/** The LedgerError code a promise rejects with, or 'resolved'. */
async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof LedgerError ? error.code : `not a LedgerError: ${String(error)}`;
  }
}

/** The LedgerError details a promise rejects with. */
async function detailsOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof LedgerError ? error.details : `not a LedgerError: ${String(error)}`;
  }
}

/** The UTC day after `day` (`YYYY-MM-DD`). */
function dayAfter(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** The UTC day before `day` (`YYYY-MM-DD`). */
function dayBefore(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** The SQLSTATE of a rejected statement, or undefined. */
function sqlStateOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code: unknown = error.code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

/**
 * Asks an independent connection for the row lock while a resolve transaction is still open. `FOR UPDATE NOWAIT`
 * answers at once: 'locked' when another transaction holds a conflicting lock (SQLSTATE 55P03), 'free' otherwise.
 */
async function updateLockOf(periodId: string): Promise<'locked' | 'free'> {
  const client = await appPool.connect();
  try {
    await client.query('BEGIN');
    try {
      await client.query('SELECT id FROM app.fiscal_periods WHERE id = $1 FOR UPDATE NOWAIT', [
        periodId,
      ]);
      return 'free';
    } catch (error) {
      if (sqlStateOf(error) === '55P03') return 'locked';
      throw error;
    } finally {
      await client.query('ROLLBACK');
    }
  } finally {
    client.release();
  }
}

/** Resolve in one transaction and, before it commits, probe `periodId` from the independent connection. */
async function locksWhileResolving(
  w: World,
  actor: Actor,
  accountingDate: string,
  periodId: string,
  options?: PeriodGuardOptions,
): Promise<{ decision: PeriodDecision; lock: 'locked' | 'free' }> {
  let lock: 'locked' | 'free' = 'free';
  const decision = await withTx(db, w.scope, actor, async (tx) => {
    const resolved = await guard.resolve(tx, w.scope, actor, accountingDate, options);
    lock = await updateLockOf(periodId);
    return resolved;
  });
  return { decision, lock };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 12 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('PeriodGuard.resolve period checks', () => {
  it('accepts any date while the entity has no period', async () => {
    // R3B-A08: the zero-period control, with no gl_books row and with live books.
    const withoutBooks = await newWorld();
    expect(await resolveAs(withoutBooks, seedingActor, '2020-01-01')).toEqual({
      accountingDate: '2020-01-01',
      periodId: null,
      periodName: null,
      moved: false,
    });

    const withLiveBooks = await newWorld();
    await setBooks(withLiveBooks, 'live', '2026-07-17');
    expect(await resolveAs(withLiveBooks, seedingActor, '2020-01-01')).toEqual({
      accountingDate: '2020-01-01',
      periodId: null,
      periodName: null,
      moved: false,
    });
  });

  it('accepts an open period and holds its row FOR SHARE until commit', async () => {
    const w = await newWorld();
    const periods = await seedYear(w);
    const actor = userActor(w.financeUserId);

    // The period that covers the date is locked FOR SHARE for the life of the transaction.
    const ashwin = month(periods, 2);
    const held = await locksWhileResolving(w, actor, ashwin.startDate, ashwin.id);
    expect(held.lock).toBe('locked');
    expect(held.decision).toEqual({
      accountingDate: ashwin.startDate,
      periodId: ashwin.id,
      periodName: ashwin.name,
      moved: false,
    });
    expect(await updateLockOf(ashwin.id)).toBe('free');

    // The period a late date moves to is locked the same way (F05 step 7's `.for('share')`).
    const shrawan = month(periods, 0);
    const bhadra = month(periods, 1);
    await setPeriod(w, shrawan.startDate, 'hard_closed');
    const moved = await locksWhileResolving(w, seedingActor, shrawan.startDate, bhadra.id);
    expect(moved.lock).toBe('locked');
    expect(moved.decision).toEqual({
      accountingDate: bhadra.startDate,
      periodId: bhadra.id,
      periodName: bhadra.name,
      moved: true,
    });
    expect(await updateLockOf(bhadra.id)).toBe('free');
  });

  it('refuses a soft-closed period for a person without the soft-closed permission', async () => {
    const w = await newWorld();
    const periods = await seedYear(w);
    const shrawan = month(periods, 0);
    await setPeriod(w, shrawan.startDate, 'soft_closed');
    await setPolicy(w, 'refuse');
    const date = shrawan.startDate;
    const refusedFor = (p: Principal, actor: Actor) => asUser(p, () => resolveAs(w, actor, date));

    // The accountant role holds no `gl.period.post_soft_closed`.
    const accountant = refusedFor(
      principalFor(w, w.accountantUserId, 'accountant'),
      userActor(w.accountantUserId),
    );
    expect(await codeOf(accountant)).toBe('PERIOD_CLOSED');
    expect(await detailsOf(accountant)).toEqual({
      periodName: shrawan.name,
      accountingDate: date,
    });

    // The grant is bound to the acting user: another finance user's principal grants nothing.
    const anotherUser = refusedFor(
      principalFor(w, w.otherFinanceUserId, 'finance'),
      userActor(w.financeUserId),
    );
    expect(await codeOf(anotherUser)).toBe('PERIOD_CLOSED');

    // ... and to the acting entity.
    const anotherEntity = refusedFor(
      principalFor(w, w.financeUserId, 'finance', randomUUID()),
      userActor(w.financeUserId),
    );
    expect(await codeOf(anotherEntity)).toBe('PERIOD_CLOSED');

    // A principal of another tenant never names this tenant's user, so it grants nothing either.
    const outsider = await newWorld();
    const anotherTenant = refusedFor(
      principalFor(outsider, outsider.financeUserId, 'finance'),
      userActor(w.financeUserId),
    );
    expect(await codeOf(anotherTenant)).toBe('PERIOD_CLOSED');
  });

  it('accepts a soft-closed period for a person with gl.period.post_soft_closed', async () => {
    const w = await newWorld();
    const periods = await seedYear(w);
    const shrawan = month(periods, 0);
    await setPeriod(w, shrawan.startDate, 'soft_closed');

    const decision = await asUser(
      principalFor(w, w.financeUserId, 'finance'),
      () => resolveAs(w, userActor(w.financeUserId), shrawan.startDate),
    );
    expect(decision).toEqual({
      accountingDate: shrawan.startDate,
      periodId: shrawan.id,
      periodName: shrawan.name,
      moved: false,
    });
  });

  it('refuses a hard-closed period even with the permission', async () => {
    const w = await newWorld();
    const periods = await seedYear(w);
    const shrawan = month(periods, 0);
    await setPeriod(w, shrawan.startDate, 'hard_closed');
    await setPolicy(w, 'refuse');

    const refused = asUser(principalFor(w, w.financeUserId, 'finance'), () =>
      resolveAs(w, userActor(w.financeUserId), shrawan.startDate),
    );
    expect(await codeOf(refused)).toBe('PERIOD_CLOSED');
    expect(await detailsOf(refused)).toEqual({
      periodName: shrawan.name,
      accountingDate: shrawan.startDate,
    });
  });

  it('moves the date to the first day of the earliest open period under first_open_period', async () => {
    const w = await newWorld();
    const periods = await seedYear(w);
    const shrawan = month(periods, 0);
    const bhadra = month(periods, 1);
    const ashwin = month(periods, 2);
    await setPeriod(w, shrawan.startDate, 'hard_closed');
    await setPeriod(w, bhadra.startDate, 'hard_closed');

    expect(await resolveAs(w, seedingActor, shrawan.startDate)).toEqual({
      accountingDate: ashwin.startDate,
      periodId: ashwin.id,
      periodName: ashwin.name,
      moved: true,
    });
  });

  it('a system actor never posts into a soft-closed period', async () => {
    const w = await newWorld();
    const periods = await seedYear(w);
    const shrawan = month(periods, 0);
    await setPeriod(w, shrawan.startDate, 'soft_closed');
    await setPolicy(w, 'refuse');

    // A finance principal is bound, as it would be inside a request, but the actor stays a system job.
    const refused = asUser(principalFor(w, w.financeUserId, 'finance'), () =>
      resolveAs(w, systemActor('gl-post'), shrawan.startDate),
    );
    expect(await codeOf(refused)).toBe('PERIOD_CLOSED');
  });

  it.each(['none', 'setup', 'trial', 'live'] as const)(
    'refuses a date no period covers once the entity has a period, in every books state (%s)',
    async (state) => {
      // R-16 as narrowed by R3B-A08: any period refuses an uncovered date, whatever the books state.
      const w = await newWorld();
      const periods = await seedYear(w);
      if (state !== 'none') await setBooks(w, state, month(periods, 0).startDate);
      const accountingDate = dayAfter(month(periods, periods.length - 1).endDate);

      const refused = resolveAs(w, seedingActor, accountingDate);
      expect(await codeOf(refused)).toBe('period_not_set_up');
      expect(await detailsOf(refused)).toEqual({ accountingDate });
    },
  );

  it('refuses a date before the books start, except an opening entry on the day before', async () => {
    // R-16 and R-18: only an opening entry may carry the day before the books start.
    const w = await newWorld();
    const periods = await seedYear(w);
    const firstDay = month(periods, 0).startDate;
    await setBooks(w, 'trial', firstDay);
    const dayBeforeStart = dayBefore(firstDay);

    const refused = resolveAs(w, seedingActor, dayBeforeStart);
    expect(await codeOf(refused)).toBe('period_not_set_up');
    expect(await detailsOf(refused)).toEqual({ accountingDate: dayBeforeStart });

    const opening = resolveAs(w, seedingActor, dayBeforeStart, { opening: true });
    expect(await opening).toEqual({
      accountingDate: dayBeforeStart,
      periodId: null,
      periodName: null,
      moved: false,
    });

    const tooEarly = resolveAs(w, seedingActor, dayBefore(dayBeforeStart), { opening: true });
    expect(await codeOf(tooEarly)).toBe('period_not_set_up');
    expect(await detailsOf(tooEarly)).toEqual({
      accountingDate: dayBefore(dayBeforeStart),
    });
  });

  it('a hard close waits for a money transaction that holds the period, and later money is refused', async () => {
    const w = await newWorld();
    const periods = await seedYear(w);
    const shrawan = month(periods, 0);
    await setPolicy(w, 'refuse');

    let releaseA!: () => void;
    const holdA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    let aHolding!: () => void;
    const aLocked = new Promise<void>((resolve) => {
      aHolding = resolve;
    });

    const txA = withTx(db, w.scope, userActor(w.financeUserId), async (tx) => {
      await guard.resolve(tx, w.scope, userActor(w.financeUserId), shrawan.startDate);
      aHolding();
      await holdA;
    });
    await aLocked;

    // Connection B runs the soft-close/hard-close row lock path (SELECT ... FOR UPDATE) with lock_timeout = '2s'.
    let bDone = false;
    const txB = withTx(
      db,
      w.scope,
      userActor(w.financeUserId),
      async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
        await tx.execute(
          sql`SELECT id FROM app.fiscal_periods WHERE id = ${shrawan.id} FOR UPDATE`,
        );
        const now = new Date();
        await tx
          .update(fiscalPeriods)
          .set({
            status: 'hard_closed',
            softClosedAt: now,
            softClosedBy: w.financeUserId,
            hardClosedAt: now,
            hardClosedBy: w.financeUserId,
            updatedAt: now,
          })
          .where(eq(fiscalPeriods.id, shrawan.id));
        bDone = true;
      },
      { audit: 'lazy' },
    );

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(bDone).toBe(false);

    releaseA();
    await txA;
    await txB;
    expect(bDone).toBe(true);

    const afterClose = asUser(principalFor(w, w.financeUserId, 'finance'), () =>
      resolveAs(w, userActor(w.financeUserId), shrawan.startDate),
    );
    expect(await codeOf(afterClose)).toBe('PERIOD_CLOSED');
  });
});
