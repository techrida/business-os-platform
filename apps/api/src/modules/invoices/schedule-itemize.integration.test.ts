// Integration tests of schedule invoice itemization on real Postgres. Real: migrations, transactions and invoice
// drafting as the app role. Faked: request context and permission assertion. Run: pnpm --filter @bos/api exec vitest
// run src/modules/invoices/schedule-itemize.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { billingScheduleLines, invoiceLines, invoiceTaxSummary } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Dec } from '@bos/money-rules';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { CurrencyEnabledService } from '../../platform/settings/currency-enabled';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import { LedgerService } from '../ledger/ledger.service';
import { InvoiceDraftingService } from './invoice-drafting.service';
import type { InvoiceCaller } from './invoice-support';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let drafting: InvoiceDraftingService;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { role: RoleKey; scope: TxScope | null } = { role: 'accountant', scope: null };
const scopeNow = (): TxScope => current.scope ?? scopeA;
const principalNow = (): Principal => ({
  userId: f.ownerUserId,
  zitadelUserId: `z-${f.ownerUserId}`,
  ...scopeNow(),
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants: grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: scopeNow(),
    actor: { kind: 'user' as const, id: f.ownerUserId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
} as unknown as InvoiceCaller;
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const decision = can(principalNow(), action, ref);
    if (!decision.allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
    }
  },
} as unknown as AuthzService;
const currencies = { assertEnabled: () => Promise.resolve() } as unknown as CurrencyEnabledService;
const key = () => `key-${randomUUID()}`;

let soSeq = 0;

async function seedGoodsOrder(opts: { withLines: boolean }): Promise<{
  salesOrderId: string;
  scheduleIds: string[];
  orderLineIds: string[];
}> {
  soSeq += 1;
  return withTx(db, scopeA, systemActor('invoice-fixture'), async (tx) => {
    const one = async (query: ReturnType<typeof sql>) =>
      (await tx.execute<{ id: string }>(query)).rows[0]!.id;
    const quotationId = await one(
      sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id,
            opportunity_id, supply_type)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`QT-${randomUUID().slice(0, 8)}`},
                  ${f.customerPartyId}, ${f.opportunityId}, 'goods') RETURNING id`,
    );
    const versionId = await one(
      sql`INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${quotationId}, 1, 'NPR', '2026-11-09', '2026-12-09') RETURNING id`,
    );
    const salesOrderId = await one(
      sql`INSERT INTO app.sales_orders (tenant_id, organization_id, supply_type, customer_party_id,
            quotation_id, quotation_version_id, status, currency, subtotal, discount_amount, taxable_amount,
            tax_amount, total, fx_rate, amount_npr, credit_days)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'goods', ${f.customerPartyId}, ${quotationId},
            ${versionId}, 'draft', 'NPR', 1149999.99, 10000.00, 1139999.99, 141700.00,
            1281699.99, 1, 1281699.99, 30) RETURNING id`,
    );

    const orderLineIds: string[] = [];
    if (opts.withLines) {
      const insertLine = async (
        lineNo: number,
        description: string,
        hsCode: string,
        hsDescription: string | null,
        quantity: string,
        unitPrice: string,
        taxCodeId: string,
        gross: string,
        discountAlloc: string,
        taxable: string,
      ) =>
        one(
          sql`INSERT INTO app.sales_order_lines (tenant_id, organization_id, sales_order_id, line_no,
                description, supply_kind, hs_code, hs_description, uom, quantity, unit_price, tax_code_id,
                gross, discount_alloc, taxable)
              VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${salesOrderId}, ${lineNo}, ${description},
                'goods', ${hsCode}, ${hsDescription}, 'pcs', ${quantity}, ${unitPrice}, ${taxCodeId},
                ${gross}, ${discountAlloc}, ${taxable}) RETURNING id`,
        );
      orderLineIds.push(
        await insertLine(
          1,
          'Laptop',
          '84713000',
          'Portable computers',
          '10.0000',
          '100000.00',
          f.taxCodeVat13Id,
          '1000000.00',
          '10000.00',
          '990000.00',
        ),
      );
      orderLineIds.push(
        await insertLine(
          2,
          'Router',
          '85176200',
          null,
          '3.0000',
          '33333.33',
          f.taxCodeVat13Id,
          '99999.99',
          '0.00',
          '99999.99',
        ),
      );
      orderLineIds.push(
        await insertLine(
          3,
          'Solar panel',
          '85414300',
          null,
          '2.0000',
          '25000.00',
          f.taxCodeExemptId,
          '50000.00',
          '0.00',
          '50000.00',
        ),
      );
    }

    await tx.execute(
      sql`INSERT INTO app.sales_order_tax_summary (tenant_id, organization_id, sales_order_id,
            tax_code_id, label, rate, base, tax)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${salesOrderId}, ${f.taxCodeVat13Id},
                  'VAT 13%', 13, 1089999.99, 141700.00),
                 (${scopeA.tenantId}, ${scopeA.organizationId}, ${salesOrderId}, ${f.taxCodeExemptId},
                  'Exempt', 0, 50000.00, 0)`,
    );
    const scheduleIds: string[] = [];
    const insertSchedule = async (
      seq: number,
      label: string,
      trigger: string,
      percent: string,
      amount: string,
      status: string,
    ) =>
      one(
        sql`INSERT INTO app.billing_schedule_lines (tenant_id, organization_id, sales_order_id, seq,
              label, "trigger", percent, amount, amount_npr, status)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${salesOrderId}, ${seq}, ${label},
              ${trigger}, ${percent}, ${amount}, ${amount}, ${status}) RETURNING id`,
      );
    scheduleIds.push(
      await insertSchedule(1, 'Advance 60%', 'advance', '60', '769019.99', 'billable'),
    );
    scheduleIds.push(
      await insertSchedule(2, 'Delivery 20%', 'delivery', '20', '256340.00', 'planned'),
    );
    scheduleIds.push(await insertSchedule(3, 'Final 20%', 'uat', '20', '256340.00', 'planned'));

    await tx.execute(
      sql`UPDATE app.sales_orders SET status = 'confirmed',
            number = ${`SO-2083/84-${String(soSeq).padStart(5, '0')}`}, seq = ${soSeq},
            fiscal_year = '2083/84', confirmed_at = now()
          WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND id = ${salesOrderId}`,
    );
    return { salesOrderId, scheduleIds, orderLineIds };
  });
}

const billable = (id: string) =>
  withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.billing_schedule_lines SET status = 'billable', version = version + 1
          WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND id = ${id}`,
    );
  });

const linesOf = (invoiceId: string) =>
  db
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(asc(invoiceLines.lineNo));

const taxOf = (invoiceId: string) =>
  db
    .select({
      taxCodeId: invoiceTaxSummary.taxCodeId,
      base: invoiceTaxSummary.base,
      tax: invoiceTaxSummary.tax,
    })
    .from(invoiceTaxSummary)
    .where(eq(invoiceTaxSummary.invoiceId, invoiceId))
    .orderBy(asc(invoiceTaxSummary.taxCodeId));

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin.end();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  drafting = new InvoiceDraftingService(
    db,
    authz,
    new AuditService(db),
    caller,
    new LedgerService(),
    currencies,
    () => new Date('2026-11-09T06:00:00Z'),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  current.role = 'accountant';
  current.scope = null;
});

describe('schedule invoice itemization', () => {
  it('creates three itemized invoices whose lines add up exactly to the order (I1)', async () => {
    const order = await seedGoodsOrder({ withLines: true });
    const first = await drafting.draftFromSchedule(
      { scheduleLineId: order.scheduleIds[0]! },
      key(),
    );
    await billable(order.scheduleIds[1]!);
    const second = await drafting.draftFromSchedule(
      { scheduleLineId: order.scheduleIds[1]! },
      key(),
    );
    await billable(order.scheduleIds[2]!);
    const third = await drafting.draftFromSchedule(
      { scheduleLineId: order.scheduleIds[2]! },
      key(),
    );
    const invoiceRows = await Promise.all(
      [first, second, third].map(({ invoice }) => linesOf(invoice.id)),
    );
    const allLines = invoiceRows.flat();

    expect(allLines.every((line) => line.salesOrderLineId !== null)).toBe(true);
    expect(
      order.orderLineIds.map((id) =>
        allLines
          .filter((line) => line.salesOrderLineId === id)
          .reduce((sum, line) => sum.plus(line.taxable), new Dec(0))
          .toFixed(2),
      ),
    ).toEqual(['990000.00', '99999.99', '50000.00']);
    expect(
      [first, second, third]
        .reduce((sum, detail) => sum.plus(detail.invoice.totals.total), new Dec(0))
        .toFixed(2),
    ).toBe('1281699.99');
  });

  it('keeps the tax summary and totals of the lump invoice (I2)', async () => {
    const itemizedOrder = await seedGoodsOrder({ withLines: true });
    const lumpOrder = await seedGoodsOrder({ withLines: false });
    const itemized = await drafting.draftFromSchedule(
      { scheduleLineId: itemizedOrder.scheduleIds[0]! },
      key(),
    );
    const lump = await drafting.draftFromSchedule(
      { scheduleLineId: lumpOrder.scheduleIds[0]! },
      key(),
    );

    const itemizedLines = await linesOf(itemized.invoice.id);
    const lumpLines = await linesOf(lump.invoice.id);
    expect(await taxOf(itemized.invoice.id)).toEqual(await taxOf(lump.invoice.id));
    expect(itemized.invoice.totals).toEqual(lump.invoice.totals);
    expect(itemizedLines).toHaveLength(3);
    expect(lumpLines).toHaveLength(2);
    expect(lumpLines.every((line) => line.uom === 'lot')).toBe(true);
  });

  it('copies item classification and units from every order line (I3)', async () => {
    const order = await seedGoodsOrder({ withLines: true });
    const detail = await drafting.draftFromSchedule(
      { scheduleLineId: order.scheduleIds[0]! },
      key(),
    );
    const lines = await linesOf(detail.invoice.id);

    expect(lines.map((line) => line.description)).toEqual(['Laptop', 'Router', 'Solar panel']);
    expect(lines).toMatchObject([
      {
        salesOrderLineId: order.orderLineIds[0],
        catalogItemId: null,
        supplyKind: 'goods',
        hsCode: '84713000',
        hsDescription: 'Portable computers',
        uom: 'pcs',
      },
      {
        salesOrderLineId: order.orderLineIds[1],
        catalogItemId: null,
        supplyKind: 'goods',
        hsCode: '85176200',
        hsDescription: null,
        uom: 'pcs',
      },
      {
        salesOrderLineId: order.orderLineIds[2],
        catalogItemId: null,
        supplyKind: 'goods',
        hsCode: '85414300',
        hsDescription: null,
        uom: 'pcs',
      },
    ]);
    expect(
      lines.every((line) =>
        new Dec(line.quantity)
          .times(line.unitPrice)
          .toDecimalPlaces(2, Dec.ROUND_HALF_UP)
          .eq(line.gross),
      ),
    ).toBe(true);
  });

  it('keeps the lump shape after an earlier lump invoice (I4)', async () => {
    const order = await seedGoodsOrder({ withLines: true });
    const advance = await drafting.draftFromSchedule(
      { scheduleLineId: order.scheduleIds[0]! },
      key(),
    );
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.invoice_lines SET sales_order_line_id = NULL
            WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
              AND invoice_id = ${advance.invoice.id}`,
      );
    });
    await billable(order.scheduleIds[1]!);
    const second = await drafting.draftFromSchedule(
      { scheduleLineId: order.scheduleIds[1]! },
      key(),
    );
    const lines = await linesOf(second.invoice.id);

    expect(lines).toHaveLength(2);
    expect(
      lines.every(
        (line) =>
          line.uom === 'lot' &&
          line.quantity === '1.0000' &&
          line.salesOrderLineId === null &&
          line.hsCode === null,
      ),
    ).toBe(true);
  });

  it('returns the line shares when a draft is discarded (I5)', async () => {
    const order = await seedGoodsOrder({ withLines: true });
    const first = await drafting.draftFromSchedule(
      { scheduleLineId: order.scheduleIds[0]! },
      key(),
    );
    const firstLines = (await linesOf(first.invoice.id)).map((line) => ({
      lineNo: line.lineNo,
      salesOrderLineId: line.salesOrderLineId,
      quantity: line.quantity,
      taxable: line.taxable,
    }));

    await drafting.discard(
      first.invoice.id,
      { expectedVersion: first.invoice.version, reason: 'Wrong period' },
      key(),
    );
    const again = await drafting.draftFromSchedule(
      { scheduleLineId: order.scheduleIds[0]! },
      key(),
    );
    const againLines = (await linesOf(again.invoice.id)).map((line) => ({
      lineNo: line.lineNo,
      salesOrderLineId: line.salesOrderLineId,
      quantity: line.quantity,
      taxable: line.taxable,
    }));

    expect(firstLines).toHaveLength(3);
    expect(firstLines.every((line) => line.salesOrderLineId !== null)).toBe(true);
    expect(againLines).toEqual(firstLines);
  });
});
