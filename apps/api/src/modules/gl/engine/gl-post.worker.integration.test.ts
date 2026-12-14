// The poster's queue worker (P7 unit F06) on a real, migrated postgres (Testcontainers, needs Docker): a gl.post.one
// job posts the named event; a gl.post.sweep job posts the events of every entity of every tenant, leaves setup
// books alone, takes at most 200 events per entity oldest first, and is not starved by events postOne skips. Run with:
// pnpm --filter @bos/api exec vitest run src/modules/gl/engine/gl-post.worker.integration.test.ts
//
// Each test uses its own tenant. A sweep visits every tenant of the database, so a test reads only its own rows.
import { randomUUID } from 'node:crypto';

import type { PostingEventV2 } from '@bos/contracts';
import {
  createStaffUser,
  createTenantWithEntity,
  glAccountRoles,
  glAccounts,
  journals,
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
import { PostingLoaderRegistry } from './posting-loader.registry';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

/** The first Finance event type that is not as-built and has at least two components. */
const TEST_EVENT = 'finance.vendor_credit_note.posted';
const DATE = '2026-08-17';

let testDb: TestDatabase;
let appPool: Pool;
let systemPool: Pool;
let db: Db;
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
async function setUpLedger(e: Entity, state: 'setup' | 'trial'): Promise<void> {
  await seedTx(e, async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.gl_books (tenant_id, organization_id, state, current_generation)
      VALUES (${e.scope.tenantId}, ${e.scope.organizationId}, ${state}, 1)`);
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

/** A tenant's default entity with books in `state`. */
async function newEntity(
  state: 'setup' | 'trial' = 'trial',
): Promise<Entity & { idpOrgId: string }> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const e = { scope, user: await staff(scope, idpOrgId), idpOrgId };
  await setUpLedger(e, state);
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

/** An as-built v1 event; no loader is registered in this file, so postOne skips it. */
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
  const tenants = new TenantRunner(db, drizzle({ client: systemPool }));
  const notify = new NotifyService(db, {} as CoreConfig, new NoDirectory(), {} as Queue);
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
});
