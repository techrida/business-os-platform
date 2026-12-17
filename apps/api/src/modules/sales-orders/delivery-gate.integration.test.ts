// Integration tests of the delivery gate (P7 C27, F1-Q32) on a real Postgres migrated to the end: the real
// SalesOrdersService, DeliveryGate, LedgerService and AuditService; faked: the request context, authz.assert (the
// real pure can() on a principal with the real role defaults) and notify. A fake dispatch caller (`dispatch`) calls
// DeliveryGate.assertReleasable in its own transaction, as Supply's dispatch will. Every refusal goes through the real
// ErrorBodyFilter. Orders are confirmed from quotations the quotation unit really writes; the golden order is
// NPR 5,045,450.00 with an unpaid 60% advance, so it starts held.
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/delivery-gate.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SalesOrderDetailSchema, type QuotationDto, type SalesOrderDetail } from '@bos/contracts';
import { MIGRATIONS_FOLDER, salesOrders } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { LedgerService } from '../ledger/ledger.service';
import { creditPosition } from '../opportunities/credit-hold';
import { seedOtherStaffUser } from '../quotations/drafting/quotation.fixture';
import { DeliveryGate, NOTHING_PENDING } from './delivery-gate';
import {
  GOLDEN_AMOUNT_NPR as AMOUNT_NPR,
  SALES_ORDERS_NOW as NOW,
  createSalesOrdersHarness,
  refusal,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = createSalesOrdersHarness({ now: NOW });
const { as, setThreshold, resetTeam } = h;
let db: typeof h.db;
let ownerPool: typeof h.ownerPool;
let f: typeof h.f;
let scopeA: TxScope;
let scopeB: TxScope;
let service: typeof h.service;
let gate: DeliveryGate;
/** A staff user who never created an order here: they act as Finance. */
let financeUser: string;

beforeAll(async () => {
  await h.setup();
  db = h.db;
  ownerPool = h.ownerPool;
  f = h.f;
  scopeA = h.scopeA;
  scopeB = h.scopeB;
  service = h.service;
  gate = new DeliveryGate(db, new LedgerService());
  financeUser = await seedOtherStaffUser(db, f);
});

afterAll(async () => {
  await h.teardown();
});

beforeEach(async () => {
  h.resetCaller();
  await resetTeam();
});

// ---------------------------------------------------------------------------------------- helpers

const acceptedQuotation = (
  catalogItemId?: string,
  beforeAccept?: (versionId: string) => Promise<void>,
): Promise<QuotationDto> => h.acceptedQuotation({ catalogItemId, beforeAccept });

/** A confirmed golden order, confirmed by the fixture's quotation owner (so they are its creator). */
async function confirmedOrder(q?: QuotationDto): Promise<string> {
  const id = await h.confirmedOrderId({ quotation: q, confirmAs: 'sales' });
  return id;
}

const parsed = (detail: SalesOrderDetail) => SalesOrderDetailSchema.parse(detail);
const release = (orderId: string, reason = 'Customer collects on site today', key?: string) =>
  service.releaseDelivery(orderId, { reason }, key ?? `release-${randomUUID()}`);
const detailOf = async (orderId: string) => parsed(await service.detail(orderId));

/** The fake dispatch caller (AC-6): the gate in a transaction of its own, as Supply's dispatch calls it. */
const dispatch = (orderId: string, scope: TxScope = scopeA) =>
  withTx(db, scope, systemActor('dispatch-test'), (tx) =>
    gate.assertReleasable(tx, scope, orderId),
  );

/** The customer's credit limit with entity A (null: none) and the order's agreed credit days. */
async function setCredit(limit: string | null, creditDays: number, orderId: string): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.party_accounts (tenant_id, organization_id, party_id, credit_limit)
          VALUES (${f.tenantId}, ${f.entityId}, ${f.customerPartyId}, ${limit})
          ON CONFLICT (tenant_id, organization_id, party_id) DO UPDATE SET credit_limit = EXCLUDED.credit_limit`,
    );
    await tx.execute(
      sql`UPDATE app.sales_orders SET credit_days = ${creditDays} WHERE id = ${orderId}`,
    );
  });
}

afterEach(async () => {
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`UPDATE app.party_accounts SET credit_limit = NULL WHERE party_id = ${f.customerPartyId}`,
    ),
  );
});

const HELD = {
  held: true,
  kind: null,
  reason: 'Waiting for the advance payment or a release',
  releasedBy: null,
  releasedAt: null,
};

describe('DeliveryGate (C27)', () => {
  it('refuses dispatch of a held order and reports it held', async () => {
    const orderId = await confirmedOrder();
    expect(await refusal(dispatch(orderId))).toMatchObject({ status: 409, code: 'delivery_hold' });
    expect(await gate.status(scopeA, orderId)).toEqual(HELD);
  });

  it('passes dispatch after a manual release and names who released it', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();
    expect(await refusal(dispatch(orderId))).toMatchObject({ status: 409, code: 'delivery_hold' });

    as('finance', financeUser);
    await release(orderId, 'Customer collects on site today');
    await expect(dispatch(orderId)).resolves.toBeUndefined();
    const status = await gate.status(scopeA, orderId);
    expect(status).toEqual({
      held: false,
      kind: 'manual',
      reason: 'Customer collects on site today',
      releasedBy: financeUser,
      releasedAt: NOW.toISOString(),
    });
  });

  it('passes an order with no advance line', async () => {
    const orderId = await confirmedOrder();
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.billing_schedule_lines SET trigger = 'milestone'
        WHERE sales_order_id = ${orderId} AND trigger = 'advance'`),
    );
    await expect(dispatch(orderId)).resolves.toBeUndefined();
    expect(await gate.status(scopeA, orderId)).toEqual({
      held: false,
      kind: null,
      reason: null,
      releasedBy: null,
      releasedAt: null,
    });
  });

  it('refuses a draft or cancelled order, and an order of another entity', async () => {
    const q = await acceptedQuotation();
    const draft = (
      await ownerPool.query<{ id: string }>(
        `SELECT id FROM app.sales_orders WHERE quotation_id = $1 AND status = 'draft'`,
        [q.id],
      )
    ).rows[0]!.id;
    expect(await refusal(dispatch(draft))).toMatchObject({
      status: 409,
      code: 'sales_order_not_open',
    });
    expect(await gate.status(scopeA, draft)).toEqual({
      held: true,
      kind: null,
      reason: 'The sales order is draft',
      releasedBy: null,
      releasedAt: null,
    });

    const orderId = await confirmedOrder();
    expect(await refusal(dispatch(orderId, scopeB))).toMatchObject({
      status: 404,
      code: 'not_found',
    });
    expect(await refusal(gate.status(scopeB, orderId))).toMatchObject({
      status: 404,
      code: 'not_found',
    });
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.sales_orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'test' WHERE id = ${orderId}`,
      ),
    );
    expect(await refusal(dispatch(orderId))).toMatchObject({
      status: 409,
      code: 'sales_order_not_open',
    });
  });

  it('a manual release and a dispatch take the same order lock', async () => {
    const orderId = await confirmedOrder();
    let unlock!: () => void;
    const held = new Promise<void>((resolve) => (unlock = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    // READ_ONLY: T1 takes no audit-chain lock, so T2 can only wait on the order lock.
    const t1 = withTx(
      db,
      scopeA,
      systemActor('lock-test'),
      async (tx) => {
        await new LedgerService().lockForMoneyCommand(tx, scopeA, [
          { rank: 'sales_order', ids: [orderId], table: salesOrders },
        ]);
        locked();
        await held;
      },
      READ_ONLY,
    );
    await lockTaken;
    let settled = false;
    const t2 = refusal(dispatch(orderId)).finally(() => {
      settled = true;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
    } finally {
      unlock();
      await t1;
    }
    expect(await t2).toMatchObject({ status: 409, code: 'delivery_hold' });
  });
});

describe('DeliveryGate credit terms (C27)', () => {
  it('releases an order on credit terms inside the limit', async () => {
    const orderId = await confirmedOrder();
    await setCredit('999999999999.00', 30, orderId);
    await expect(dispatch(orderId)).resolves.toBeUndefined();
    expect((await gate.status(scopeA, orderId)).kind).toBe('credit_terms');
    as('finance', financeUser);
    const detail = await detailOf(orderId);
    expect(detail.deliveryReleased).toBe(true);
    expect(detail.deliveryRelease?.kind).toBe('credit_terms');
    expect(detail.can?.releaseDelivery).toBe(false);
    expect(await refusal(release(orderId))).toMatchObject({
      status: 409,
      code: 'delivery_already_released',
    });
  });

  it('holds an order over the limit, with no limit, or without credit days', async () => {
    const orderId = await confirmedOrder();
    for (const [limit, days] of [
      ['1.00', 30],
      [null, 30],
      ['999999999999.00', 0],
    ] as const) {
      await setCredit(limit, days, orderId);
      expect(await refusal(dispatch(orderId)), `${limit} ${days}`).toMatchObject({
        status: 409,
        code: 'delivery_hold',
      });
    }
  });

  it('the limit itself is inside it; one paisa less is over', async () => {
    const orderId = await confirmedOrder();
    const p = await withTx(db, scopeA, systemActor('test'), (tx) =>
      creditPosition(tx, scopeA, f.customerPartyId, NOTHING_PENDING),
    );
    await setCredit(p.exposureWithOrder, 30, orderId);
    await expect(dispatch(orderId)).resolves.toBeUndefined();
    await setCredit(new Dec(p.exposureWithOrder).minus('0.01').toFixed(2), 30, orderId);
    expect(await refusal(dispatch(orderId))).toMatchObject({ status: 409, code: 'delivery_hold' });
  });
});

/** A catalogue item of the fixture's tenant (S20's NOT NULL columns). */
async function seedItem(): Promise<string> {
  const code = `U${randomUUID().slice(0, 8)}`;
  return withTx(db, scopeA, systemActor('test'), async (tx) => {
    const unit = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${f.tenantId}, ${code}) RETURNING id`,
    );
    const item = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id)
          VALUES (${f.tenantId}, ${`ITEM-${code}`}, 'Platform build', 'non_stock', ${unit.rows[0]!.id})
          RETURNING id`,
    );
    return item.rows[0]!.id;
  });
}

const lineItemOf = async (orderId: string) =>
  (
    await ownerPool.query<{ catalog_item_id: string | null }>(
      'SELECT catalog_item_id FROM app.sales_order_lines WHERE sales_order_id = $1',
      [orderId],
    )
  ).rows.map((r) => r.catalog_item_id);

describe('catalogue item on order lines (C27)', () => {
  it("an order line keeps its quotation line's catalogue item", async () => {
    const item = await seedItem();
    const orderId = await confirmedOrder(await acceptedQuotation(item));
    expect((await detailOf(orderId)).lines[0]?.catalogItemId).toBe(item);
    expect(await lineItemOf(orderId)).toEqual([item]);
  });

  it('an id that names no catalogue item is not copied', async () => {
    const missing = randomUUID();
    const q = await acceptedQuotation(undefined, async (versionId) => {
      // 0945 checks every new and changed line, so the legacy row is seeded as a database that predates the
      // key holds it: without the key, then the real 0945 SQL puts it back and leaves it NOT VALID.
      const source = await readFile(
        join(MIGRATIONS_FOLDER, '0945_quotation_lines_catalog_item_fk.sql'),
        'utf8',
      );
      const client = await ownerPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT
          set_config('bos.actor_kind', 'system', true),
          set_config('bos.actor_id', 'system:delivery-gate-test', true),
          set_config('bos.correlation_id', 'delivery-gate-test-0001', true)`);
        await client.query(
          'ALTER TABLE app.quotation_lines DROP CONSTRAINT quotation_lines_catalog_item_fk',
        );
        await client.query(
          'UPDATE app.quotation_lines SET catalog_item_id = $1 WHERE version_id = $2',
          [missing, versionId],
        );
        for (const statement of source
          .split('--> statement-breakpoint')
          .map((s) => s.trim())
          .filter(Boolean)) {
          await client.query(statement);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      const fk = await ownerPool.query<{ convalidated: boolean }>(
        "SELECT convalidated FROM pg_constraint WHERE conrelid = 'app.quotation_lines'::regclass AND conname = 'quotation_lines_catalog_item_fk'",
      );
      expect(fk.rows).toEqual([{ convalidated: false }]);
      const legacy = await ownerPool.query<{ catalog_item_id: string | null }>(
        'SELECT catalog_item_id FROM app.quotation_lines WHERE version_id = $1',
        [versionId],
      );
      expect(legacy.rows).toEqual([{ catalog_item_id: missing }]);
    });
    const orderId = await confirmedOrder(q);
    expect((await detailOf(orderId)).lines[0]?.catalogItemId).toBeNull();
    expect(await lineItemOf(orderId)).toEqual([null]);
  });
});
