// Integration tests of InventoryCloseCheck (P7 unit F25): I1 to I4.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/close/inventory.check.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  PERIOD_CLOSE_ITEM_KEYS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { StockCloseReadService } from '../../payables/bills/stock-match/stock-close-read.service';
import {
  createS27Fixture,
  type S27Fixture,
  type S27World,
} from '../../payables/bills/stock-match/test/stock-match.fixture';
import { GlPosterService } from '../engine/gl-poster.service';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import { GlPeriodsCaller } from '../periods/gl-periods.caller';
import { GlPeriodsController } from '../periods/gl-periods.controller';
import { GlPeriodsService } from '../periods/gl-periods.service';
import { registerPassingChecks } from './close-checks.test-helpers';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseController } from './gl-close.controller';
import { GlCloseService } from './gl-close.service';
import { GlYearCloseService } from './gl-year-close.service';
import { InventoryCloseCheck } from './inventory.check';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

let f: S27Fixture;
let periods: GlPeriodsController;
let closeCtl: GlCloseController;

const current: {
  world: S27World | null;
  userId: string;
  role: RoleKey;
} = { world: null, userId: '', role: 'finance' };

function as(w: S27World, userId: string): void {
  current.world = w;
  current.userId = userId;
  current.role = 'finance';
}

const grants = new Map<Permission, Scope>([
  ['gl.period.close', 'all'],
  ['gl.report.read', 'all'],
  ...(Object.entries(DEFAULT_ROLE_PERMISSIONS.finance) as [Permission, Scope][]),
]);

const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...current.world!.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: current.world!.w.idpOrgId,
  roles: ['finance'],
  departmentId: null,
  status: 'active',
  grants,
});

const caller = {
  current: () => ({
    scope: current.world!.scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'inventory-check-test' },
    principal: principalNow(),
  }),
};

async function httpErrorOf(run: () => Promise<unknown>): Promise<HttpException> {
  try {
    await run();
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

const bodyOf = (e: HttpException) =>
  e.getResponse() as { code?: string; message?: string; details?: Record<string, string> };

async function accountId(w: S27World, code: string): Promise<string> {
  const result = await withTx(f.db, w.scope, systemActor('inventory-check-test'), (tx) =>
    tx.execute<{ id: string }>(
      sql`SELECT id FROM app.gl_accounts WHERE tenant_id = ${w.scope.tenantId}
            AND organization_id = ${w.scope.organizationId} AND code = ${code}`,
    ),
  );
  return result.rows[0]!.id;
}

async function setStockStart(w: S27World, date: string | null): Promise<void> {
  await withTx(f.db, w.scope, systemActor('inventory-check-test'), (tx) =>
    tx.execute(
      sql`UPDATE app.gl_books SET stock_valuation_start_date = ${date}
           WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}`,
    ),
  );
}

async function insertJournal(
  w: S27World,
  accountingDate: string,
  lines: { accountId: string; debit: string; credit: string }[],
): Promise<void> {
  const total = lines.reduce((sum, line) => sum + Number(line.debit), 0);
  const sourceId = randomUUID();
  await withTx(f.db, w.scope, systemActor('inventory-check-test'), async (tx) => {
    const ev = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event, accounting_date)
          VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 'tax_invoice', ${sourceId}, 'invoice_issued', ${accountingDate})
          RETURNING id`,
    );
    const journal = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.journals
            (tenant_id, organization_id, generation, posting_event_id, accounting_date, document_date,
             journal_type, source_type, source_id, total_npr)
          VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 1, ${ev.rows[0]!.id}, ${accountingDate},
                  ${accountingDate}, 'system', 'tax_invoice', ${sourceId}, ${total.toFixed(2)})
          RETURNING id`,
    );
    for (const [index, line] of lines.entries()) {
      await tx.execute(
        sql`INSERT INTO app.journal_lines
              (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr, credit_npr,
               currency, amount, fx_rate, accounting_date, generation)
            VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${journal.rows[0]!.id}, ${index + 1},
                    ${line.accountId}, ${line.debit}, ${line.credit}, 'NPR',
                    ${line.debit !== '0.00' ? line.debit : line.credit}, 1, ${accountingDate}, 1)`,
      );
    }
  });
}

async function seedPeriods(w: S27World): Promise<{ m1: string; m2: string }> {
  return withTx(f.db, w.scope, systemActor('inventory-check-test'), async (tx) => {
    const year = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
          VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, '2083/84', '2026-07-17', '2027-07-16')
          RETURNING id`,
    );
    const m1 = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.fiscal_periods
            (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
          VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${year.rows[0]!.id}, 1, 2083, 8,
                  'Kartik 2083', '2026-11-01', '2026-11-16') RETURNING id`,
    );
    const m2 = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.fiscal_periods
            (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
          VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${year.rows[0]!.id}, 2, 2083, 9,
                  'Mangsir 2083', '2026-11-17', '2026-12-16') RETURNING id`,
    );
    return { m1: m1.rows[0]!.id, m2: m2.rows[0]!.id };
  });
}

async function setPeriodStatus(
  w: S27World,
  periodId: string,
  status: 'open' | 'soft_closed' | 'hard_closed',
  userId: string,
): Promise<void> {
  await withTx(f.db, w.scope, systemActor('inventory-check-test'), (tx) =>
    tx.execute(sql`
      UPDATE app.fiscal_periods SET status = ${status},
        soft_closed_at = CASE WHEN ${status} = 'open' THEN NULL ELSE now() END,
        soft_closed_by = CASE WHEN ${status} = 'open' THEN NULL ELSE ${userId}::uuid END,
        hard_closed_at = CASE WHEN ${status} = 'hard_closed' THEN now() END,
        hard_closed_by = CASE WHEN ${status} = 'hard_closed' THEN ${userId}::uuid END,
        version = version + 1
      WHERE id = ${periodId}`),
  );
}

function stubStock(check: {
  stockValueNpr: string;
  receiptClearingTotalNpr: string;
  unapprovedAdjustments: unknown[];
}) {
  const closeCheck = vi.fn(() =>
    Promise.resolve({
      cutoffDate: '2026-11-30',
      stockValueNpr: check.stockValueNpr,
      unapprovedAdjustments: check.unapprovedAdjustments,
      receiptClearing: [],
      receiptClearingTotalNpr: check.receiptClearingTotalNpr,
    }),
  );
  return { service: { closeCheck } as unknown as StockCloseReadService, closeCheck };
}

async function runCheck(
  w: S27World,
  stock: StockCloseReadService,
  endDate = '2026-11-30',
): Promise<{ ok: boolean; blockers: number; detail: string }> {
  const registry = new CloseCheckRegistry();
  const check = new InventoryCloseCheck(registry, stock);
  check.onModuleInit();
  return withTx(f.db, w.scope, systemActor('inventory-check-test'), (tx) =>
    check.run(tx, w.scope, { id: randomUUID(), startDate: '2026-11-01', endDate }),
  );
}

beforeAll(async () => {
  f = await createS27Fixture();
  const registry = new CloseCheckRegistry();
  registerPassingChecks(registry, ['inventory']);
  new InventoryCloseCheck(registry, f.closeRead).onModuleInit();
  const moduleRef = await Test.createTestingModule({
    controllers: [GlPeriodsController, GlCloseController],
    providers: [
      GlPeriodsService,
      GlCloseService,
      GlYearCloseService,
      { provide: DB, useValue: f.db },
      { provide: GlPeriodsCaller, useValue: caller },
      { provide: GlCloseCaller, useValue: caller },
      { provide: AuditService, useValue: f.audit },
      { provide: ApprovalsService, useValue: f.approvals },
      { provide: EventsService, useValue: new EventsService() },
      { provide: CloseCheckRegistry, useValue: registry },
      { provide: LedgerService, useValue: f.ledger },
      {
        provide: GlPosterService,
        useValue: {
          unpostedCount: vi.fn(() => Promise.resolve(0)),
        },
      },
      { provide: RoleCache, useValue: new RoleCache(f.db) },
    ],
  }).compile();
  const periodsService = moduleRef.get(GlPeriodsService);
  const close = moduleRef.get(GlCloseService);
  close.onModuleInit();
  periods = moduleRef.get(GlPeriodsController);
  closeCtl = moduleRef.get(GlCloseController);
  // Keep the periods controller available for type checks; not all cases use the year creation route.
  void periods;
  void periodsService;
}, 240_000);

afterAll(async () => {
  if (f) await f.stop();
});

describe('InventoryCloseCheck', () => {
  it('I1: passes when stock, inventory accounts and receipt clearing agree', async () => {
    const w = await f.newWorld();
    await setStockStart(w, '2026-11-01');
    const inventory = await accountId(w, 'INV-1');
    const grni = await accountId(w, 'R-grni');
    const equity = await accountId(w, 'R-opening_balance_equity');
    await insertJournal(w, '2026-11-05', [
      { accountId: inventory, debit: '1000.00', credit: '0.00' },
      { accountId: grni, debit: '0.00', credit: '400.00' },
      { accountId: equity, debit: '0.00', credit: '600.00' },
    ]);
    const stub = stubStock({
      stockValueNpr: '1000.00',
      receiptClearingTotalNpr: '400.00',
      unapprovedAdjustments: [],
    });
    const result = await runCheck(w, stub.service);
    expect(result.ok).toBe(true);
    expect(result.blockers).toBe(0);
    expect(result.detail.startsWith('Stock agrees')).toBe(true);
  });

  it.each([
    [
      'stock mismatch',
      { stockValueNpr: '900.00', receiptClearingTotalNpr: '400.00', unapprovedAdjustments: [] },
      1,
      'Stock ledger NPR 900.00, inventory accounts NPR 1000.00',
    ],
    [
      'clearing mismatch',
      { stockValueNpr: '1000.00', receiptClearingTotalNpr: '0.00', unapprovedAdjustments: [] },
      1,
      'Open receipts NPR 0.00, receipt clearing account NPR 400.00',
    ],
    [
      'two waiting adjustments',
      {
        stockValueNpr: '1000.00',
        receiptClearingTotalNpr: '400.00',
        unapprovedAdjustments: [{ id: 'a' }, { id: 'b' }],
      },
      2,
      '2 stock adjustment(s) waiting for approval',
    ],
  ])(
    'I2: counts each mismatch and each waiting adjustment (%s)',
    async (_name, stock, blockers, detail) => {
      const w = await f.newWorld();
      await setStockStart(w, '2026-11-01');
      const inventory = await accountId(w, 'INV-1');
      const grni = await accountId(w, 'R-grni');
      const equity = await accountId(w, 'R-opening_balance_equity');
      await insertJournal(w, '2026-11-05', [
        { accountId: inventory, debit: '1000.00', credit: '0.00' },
        { accountId: grni, debit: '0.00', credit: '400.00' },
        { accountId: equity, debit: '0.00', credit: '600.00' },
      ]);
      const result = await runCheck(w, stubStock(stock).service);
      expect(result.ok).toBe(false);
      expect(result.blockers).toBe(blockers);
      expect(result.detail).toContain(detail);
    },
  );

  it('I3: does not ask the stock ledger before stock valuation starts', async () => {
    const w = await f.newWorld();
    const stub = stubStock({
      stockValueNpr: '0.00',
      receiptClearingTotalNpr: '0.00',
      unapprovedAdjustments: [],
    });
    await setStockStart(w, null);
    let result = await runCheck(w, stub.service);
    expect(result).toEqual({
      ok: true,
      blockers: 0,
      detail: 'Stock is not valued in the books for this month',
    });
    expect(stub.closeCheck).not.toHaveBeenCalled();

    await setStockStart(w, '2026-12-01');
    result = await runCheck(w, stub.service, '2026-11-30');
    expect(result.ok).toBe(true);
    expect(result.detail).toBe('Stock is not valued in the books for this month');
    expect(stub.closeCheck).not.toHaveBeenCalled();
  });

  it('I4: two-month fixture: a late bill with the right tax period passes, a missing clearing journal or a movement with no journal blocks', async () => {
    // Case a: M1 hard closed, receipt in M1 with journal; a bill dated in M1 booked on M2's first open day
    // (tax_period_date = first day of M2, A-13 option b) passes and M2 hard closes.
    const wa = await f.newWorld();
    await wa.startValuation('2026-11-01');
    await wa.approveAdjustment(await wa.activationId());
    const pa = await seedPeriods(wa);
    const ra = await wa.receive({
      item: wa.items.CAB,
      quantity: '1',
      unitPrice: '1000.00',
      receivedAt: '2026-11-02',
    });
    await wa.balances();
    await setPeriodStatus(wa, pa.m1, 'hard_closed', wa.users.acct);
    const billA = await wa.bill({
      poId: ra.poId,
      invoiceDate: '2026-11-05',
      lines: [
        {
          poLineId: ra.poLineId,
          quantity: '1',
          unitPrice: '1000.00',
          taxCodeId: wa.w.taxCodeCreditable,
          accountId: null,
        },
      ],
    });
    const billRowA = await wa.rows<{ accounting_date: string; tax_period_date: string }>(
      sql`SELECT pe.accounting_date::text, b.tax_period_date::text
            FROM app.vendor_bills b
            LEFT JOIN app.posting_events pe ON pe.tenant_id = b.tenant_id
              AND pe.organization_id = b.organization_id AND pe.source_type = 'vendor_bill'
              AND pe.source_id = b.id AND pe.event = 'vendor_bill_posted'
           WHERE b.id = ${billA}`,
    );
    expect(billRowA[0]?.tax_period_date).toBe('2026-11-17');
    await wa.balances();
    await setPeriodStatus(wa, pa.m2, 'soft_closed', wa.users.acct);

    as(wa, wa.users.acct);
    const checklistA = await closeCtl.getChecklist(pa.m2);
    const inventoryA = checklistA.items.find((item) => item.key === 'inventory')!;
    expect(inventoryA.checkResult.ok).toBe(true);
    for (const item of checklistA.items) {
      await closeCtl.sign(pa.m2, item.key, randomUUID(), { expectedVersion: item.version });
    }
    as(wa, wa.users.fin);
    const closedA = await periods.hardClose(pa.m2, randomUUID(), {
      expectedVersion: checklistA.period.version,
    });
    expect(closedA.status).toBe('hard_closed');

    // Case b: the bill was approved while M1 was still open, so its clearing journal stayed in M1 (tax_period_date
    // left in M1) and is refused after M1 hard closes. GRNI keeps the receipt credit while S27 sees the receipt
    // cleared, so the inventory item fails and M2 cannot close.
    const wb = await f.newWorld();
    await wb.startValuation('2026-11-01');
    await wb.approveAdjustment(await wb.activationId());
    const pb = await seedPeriods(wb);
    const rb = await wb.receive({
      item: wb.items.CAB,
      quantity: '1',
      unitPrice: '1000.00',
      receivedAt: '2026-11-02',
    });
    await wb.balances();
    await wb.bill({
      poId: rb.poId,
      invoiceDate: '2026-11-05',
      lines: [
        {
          poLineId: rb.poLineId,
          quantity: '1',
          unitPrice: '1000.00',
          taxCodeId: wb.w.taxCodeCreditable,
          accountId: null,
        },
      ],
    });
    await setPeriodStatus(wb, pb.m1, 'hard_closed', wb.users.acct);
    await wb.balances();
    await setPeriodStatus(wb, pb.m2, 'soft_closed', wb.users.acct);
    as(wb, wb.users.acct);
    const checklistB = await closeCtl.getChecklist(pb.m2);
    const inventoryB = checklistB.items.find((item) => item.key === 'inventory')!;
    expect(inventoryB.checkResult.ok).toBe(false);
    expect(inventoryB.blockerCount).toBe(1);
    as(wb, wb.users.fin);
    const refusedB = await httpErrorOf(() =>
      periods.hardClose(pb.m2, randomUUID(), { expectedVersion: checklistB.period.version }),
    );
    expect(refusedB.getStatus()).toBe(409);
    expect(bodyOf(refusedB).code).toBe('close_checklist_open');

    // Case c: a stock movement in M2 with no journal leaves stock value below the inventory accounts.
    const wc = await f.newWorld();
    await wc.startValuation('2026-11-01');
    await wc.approveAdjustment(await wc.activationId());
    const pc = await seedPeriods(wc);
    const rc = await wc.receive({
      item: wc.items.CAB,
      quantity: '1',
      unitPrice: '1000.00',
      receivedAt: '2026-11-02',
    });
    await wc.balances();
    await setPeriodStatus(wc, pc.m1, 'hard_closed', wc.users.acct);
    await wc.bill({
      poId: rc.poId,
      invoiceDate: '2026-11-05',
      lines: [
        {
          poLineId: rc.poLineId,
          quantity: '1',
          unitPrice: '1000.00',
          taxCodeId: wc.w.taxCodeCreditable,
          accountId: null,
        },
      ],
    });
    await wc.balances();
    await wc.sell(wc.items.CAB, '1', '2026-11-20');
    await setPeriodStatus(wc, pc.m2, 'soft_closed', wc.users.acct);
    as(wc, wc.users.acct);
    const checklistC = await closeCtl.getChecklist(pc.m2);
    const inventoryC = checklistC.items.find((item) => item.key === 'inventory')!;
    expect(inventoryC.checkResult.ok).toBe(false);
    expect(checklistC.items.map((item) => item.key)).toEqual([...PERIOD_CLOSE_ITEM_KEYS]);
  });
});
