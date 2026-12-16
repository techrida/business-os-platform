// Integration tests of the VAT and TDS tie-outs after the tax-period move and tax payments (P7 unit F21, G1 to G3).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/loaders/tax-tie-outs.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { createStaffUser, fiscalPeriods, fiscalYears } from '@bos/db';
import { bsPeriodsOf } from '@bos/locale';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { systemActor, withTx, type Actor } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { PayoutReadService } from '../../payouts/payout-read.service';
import { PayoutsService } from '../../payouts/payouts.service';
import { TaxAuthorityPayeeHandler } from '../../tax/returns/tax-authority-payee.handler';
import {
  TaxPaymentDocumentOwnerPolicy,
  TaxReturnDocumentOwnerPolicy,
  drizzleTaxReturnHeadLoader,
} from '../../tax/returns/tax-return-owner.policy';
import { TaxReturnReader } from '../../tax/returns/tax-return.reader';
import { TaxPaymentsService } from '../../tax/returns/tax-payments.service';
import { TaxReturnsService } from '../../tax/returns/tax-returns.service';
import { createLoaderHarness, type LoaderHarness, type World } from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const NOW = new Date('2026-12-20T04:00:00Z');
const BS = bsPeriodsOf('2083/84');
const bsOf = (day: string) => BS.find((p) => p.start <= day && day <= p.end)!;
const M_BS = bsOf('2026-11-25');
const PREV_BS = bsOf('2026-10-25');

const ALL: readonly Permission[] = [
  'tax.register.read',
  'tax.return.prepare',
  'tax.return.file',
  'payables.payout.record',
  'payables.payout.confirm',
];

let h: LoaderHarness;

interface Ctx {
  w: World;
  periodId: string;
  periodName: string;
  periodStart: string;
  periodEnd: string;
  userId: string;
  approverId: string;
}

function principalFor(w: World, userId: string, perms: readonly Permission[]): Principal {
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    ...w.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: w.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map(perms.map((p) => [p, 'all' as const])),
  };
}

function callerFor(w: World, userId: string, perms: readonly Permission[] = ALL) {
  return {
    current: () => ({
      scope: w.scope,
      actor: {
        kind: 'user' as const,
        id: userId,
        correlationId: 'tax-tie-out-test',
      } satisfies Actor,
      principal: principalFor(w, userId, perms),
    }),
  };
}

async function setup(): Promise<Ctx> {
  const w = await h.newWorld();
  await h.seedBooks(w);
  const userId = (
    await createStaffUser(h.appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: ['finance'] })
  ).userId;
  const approverId = (
    await createStaffUser(h.appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: ['finance'] })
  ).userId;
  const period = await withTx(h.db, w.scope, systemActor('test'), async (tx) => {
    const [year] = await tx
      .insert(fiscalYears)
      .values({ ...w.scope, label: '2083/84', startDate: BS[0]!.start, endDate: BS[11]!.end })
      .returning({ id: fiscalYears.id });
    const rows = await tx
      .insert(fiscalPeriods)
      .values(
        BS.map((p) => ({
          ...w.scope,
          fiscalYearId: year!.id,
          periodNo: p.periodNo,
          bsYear: p.bsYear,
          bsMonth: p.bsMonth,
          name: p.name,
          startDate: p.start,
          endDate: p.end,
        })),
      )
      .returning({
        id: fiscalPeriods.id,
        periodNo: fiscalPeriods.periodNo,
        name: fiscalPeriods.name,
        startDate: fiscalPeriods.startDate,
        endDate: fiscalPeriods.endDate,
      });
    return rows.find((r) => r.periodNo === M_BS.periodNo)!;
  });
  return {
    w,
    periodId: period.id,
    periodName: period.name,
    periodStart: period.startDate,
    periodEnd: period.endDate,
    userId,
    approverId,
  };
}

function returnsAs(c: Ctx) {
  return new TaxReturnsService(
    h.db,
    new AuditService(h.db),
    callerFor(c.w, c.userId) as never,
    new TaxReturnReader(),
    h.ledger,
    h.poster,
    () => NOW,
  );
}

function documentsFor(c: Ctx, userId: string): DocumentsService {
  const audit = new AuditService(h.db);
  const principal = principalFor(c.w, userId, ALL);
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      if (!can(principal, action, ref).allowed) throw new Error('forbidden');
    },
  };
  const documents = new DocumentsService(
    h.db,
    {} as never,
    {} as never,
    {} as never,
    authz as never,
    audit,
  );
  documents.registerOwner(new TaxReturnDocumentOwnerPolicy(drizzleTaxReturnHeadLoader(h.db)));
  documents.registerOwner(new TaxPaymentDocumentOwnerPolicy());
  return documents;
}

function payoutsAs(c: Ctx, userId: string) {
  const caller = callerFor(c.w, userId);
  const principal = principalFor(c.w, userId, ALL);
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      if (!can(principal, action, ref).allowed) throw new Error('forbidden');
    },
  };
  const documents = documentsFor(c, userId);
  const read = new PayoutReadService(h.db);
  const payouts = new PayoutsService(
    h.db,
    new AuditService(h.db),
    authz as never,
    caller as never,
    documents,
    new EventsService(),
    h.ledger,
    new MoneyService(h.db, { get: () => Promise.resolve(7) } as never),
    {
      notifyUser: vi.fn(() => Promise.resolve(undefined)),
      notifyRole: vi.fn(() => Promise.resolve(undefined)),
    } as never,
    new NumberingService(),
    read,
  );
  payouts.registerPayeeHandler(new TaxAuthorityPayeeHandler(h.ledger, () => NOW));
  return payouts;
}

function paymentsAs(c: Ctx, userId: string): TaxPaymentsService {
  const caller = callerFor(c.w, userId);
  const principal = principalFor(c.w, userId, ALL);
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      if (!can(principal, action, ref).allowed) throw new Error('forbidden');
    },
  };
  const documents = documentsFor(c, userId);
  const read = new PayoutReadService(h.db);
  const payouts = new PayoutsService(
    h.db,
    new AuditService(h.db),
    authz as never,
    caller as never,
    documents,
    new EventsService(),
    h.ledger,
    new MoneyService(h.db, { get: () => Promise.resolve(7) } as never),
    {
      notifyUser: vi.fn(() => Promise.resolve(undefined)),
      notifyRole: vi.fn(() => Promise.resolve(undefined)),
    } as never,
    new NumberingService(),
    read,
  );
  payouts.registerPayeeHandler(new TaxAuthorityPayeeHandler(h.ledger, () => NOW));
  return new TaxPaymentsService(
    h.db,
    new AuditService(h.db),
    caller as never,
    documents,
    {
      notifyUser: vi.fn(() => Promise.resolve(undefined)),
      notifyRole: vi.fn(() => Promise.resolve(undefined)),
    } as never,
    payouts,
    read,
    new TaxReturnReader(),
  );
}

async function setTaxPeriod(c: Ctx, table: 'invoices' | 'vendor_bills', id: string, day: string) {
  if (table === 'vendor_bills') {
    await withTx(h.db, c.w.scope, systemActor('test'), (tx) =>
      tx.execute(
        `UPDATE app.vendor_bills SET tax_period_date = '${day}'::date WHERE id = '${id}'::uuid`,
      ),
    );
    return;
  }
  const client = await h.ownerPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:tax-tieout', true),
              set_config('bos.correlation_id', 'tax-tieout-0001', true)`,
      [c.w.scope.tenantId, c.w.scope.organizationId],
    );
    await client.query(`ALTER TABLE app.invoices DISABLE TRIGGER "invoices_guard"`);
    await client.query(`UPDATE app.invoices SET tax_period_date = $1::date WHERE id = $2::uuid`, [
      day,
      id,
    ]);
    await client.query('COMMIT');
    await client.query(`ALTER TABLE app.invoices ENABLE TRIGGER "invoices_guard"`);
  } finally {
    await client
      .query(`ALTER TABLE app.invoices ENABLE TRIGGER "invoices_guard"`)
      .catch(() => undefined);
    client.release();
  }
}

async function cleanDoc(c: Ctx, ownerType: string, ownerId: string): Promise<string> {
  return withTx(h.db, c.w.scope, systemActor('test'), async (tx) => {
    const res = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
      VALUES (${c.w.scope.tenantId}::uuid, ${c.w.scope.organizationId}::uuid, ${ownerType}, ${ownerId}::uuid)
      RETURNING id`);
    const id = res.rows[0]!.id;
    await tx.execute(sql`
      INSERT INTO app.document_versions
        (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key, status)
      VALUES (${c.w.scope.tenantId}::uuid, ${c.w.scope.organizationId}::uuid, ${id}::uuid, 1,
              'proof.pdf', 'application/pdf', 1024, ${`${c.w.scope.tenantId}/${randomUUID()}`}, 'clean')`);
    return id;
  });
}

async function setFiling(c: Ctx): Promise<void> {
  await withTx(h.db, c.w.scope, systemActor('test'), (tx) =>
    tx.execute(sql`
      INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
      SELECT ${c.w.scope.tenantId}::uuid, ${c.w.scope.organizationId}::uuid, 'tax.vat_filing_enabled',
             coalesce(max(version), 0) + 1, 'true'::jsonb
        FROM app.settings
       WHERE tenant_id = ${c.w.scope.tenantId}::uuid
         AND organization_id = ${c.w.scope.organizationId}::uuid
         AND key = 'tax.vat_filing_enabled'`),
  );
}

beforeAll(async () => {
  h = await createLoaderHarness(drizzle as never);
});

afterAll(async () => {
  await h?.stop();
});

describe('VAT tie-outs read the tax period and ignore filings', () => {
  it('G1 T6 and T7 read the tax period', async () => {
    const c = await setup();
    const prev = BS.find((p) => p.name === PREV_BS.name)!;
    const inv = await h.issueInvoice(c.w, {
      issueDate: prev.start,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    await setTaxPeriod(c, 'invoices', inv.invoiceId, c.periodStart);
    const bill = await h.approveBill(c.w, {
      invoiceDate: prev.start,
      lines: [{ net: '1000.00', vat: '130.00', creditable: true }],
    });
    await setTaxPeriod(c, 'vendor_bills', bill.billId, c.periodStart);
    // F05 moves the posting event's accounting date with the tax period; mirror that on the journal date.
    const client = await h.ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
                set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:tax-tieout', true),
                set_config('bos.correlation_id', 'tax-tieout-0001', true)`,
        [c.w.scope.tenantId, c.w.scope.organizationId],
      );
      await client.query(
        `ALTER TABLE app.posting_events DISABLE TRIGGER "posting_events_append_only"`,
      );
      await client.query(
        `UPDATE app.posting_events SET accounting_date = $1::date
          WHERE tenant_id = $2::uuid AND organization_id = $3::uuid
            AND ((source_type = 'tax_invoice' AND source_id = $4::uuid)
              OR (source_type = 'vendor_bill' AND source_id = $5::uuid))`,
        [c.periodStart, c.w.scope.tenantId, c.w.scope.organizationId, inv.invoiceId, bill.billId],
      );
      await client.query('COMMIT');
      await client.query(
        `ALTER TABLE app.posting_events ENABLE TRIGGER "posting_events_append_only"`,
      );
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      await client
        .query(`ALTER TABLE app.posting_events ENABLE TRIGGER "posting_events_append_only"`)
        .catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    await h.postAll(c.w);
    const before = await h.tieOuts(c.w, prev.end);
    const t6Before = before.find((t) => t.key === 'T6');
    const t7Before = before.find((t) => t.key === 'T7');
    expect(t6Before?.difference).toBe('0.00');
    expect(t7Before?.difference).toBe('0.00');
    expect(t6Before?.right).toBe('0.00');
    expect(t7Before?.right).toBe('0.00');
    const moved = await h.tieOuts(c.w, c.periodEnd);
    expect(moved.find((t) => t.key === 'T6')?.difference).toBe('0.00');
    expect(moved.find((t) => t.key === 'T7')?.difference).toBe('0.00');
    expect(moved.find((t) => t.key === 'T6')?.right).toBe('130.00');
    expect(moved.find((t) => t.key === 'T7')?.right).toBe('130.00');
  });

  it('G2 a filed return does not break the VAT tie-outs', async () => {
    const c = await setup();
    await h.issueInvoice(c.w, {
      issueDate: c.periodStart,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    await h.approveBill(c.w, {
      invoiceDate: c.periodStart,
      lines: [{ net: '1000.00', vat: '130.00', creditable: true }],
    });
    await h.postAll(c.w);
    const returns = returnsAs(c);
    const opened = await returns.open({ kind: 'vat', fiscalPeriodId: c.periodId }, randomUUID());
    const prepared = await returns.prepare(
      opened.id,
      { expectedVersion: opened.version },
      randomUUID(),
    );
    await setFiling(c);
    const proof = await cleanDoc(c, 'tax_return', opened.id);
    await returns.file(
      opened.id,
      {
        expectedVersion: prepared.version,
        filedOn: '2026-12-20',
        filingReference: 'IRD-001',
        proofDocumentId: proof,
      },
      randomUUID(),
    );
    await h.postAll(c.w);
    const ties = await h.tieOuts(c.w, c.periodEnd);
    expect(ties.find((t) => t.key === 'T6')?.difference).toBe('0.00');
    expect(ties.find((t) => t.key === 'T7')?.difference).toBe('0.00');
  });

  it('G3 T8 subtracts confirmed TDS payments by their posting day', async () => {
    const c = await setup();
    await h.approveBill(c.w, {
      invoiceDate: c.periodStart,
      lines: [{ net: '10000.00', vat: '0.00', tds: '150.00', creditable: true }],
    });
    await h.postAll(c.w);
    const proof = await cleanDoc(c, 'tax_payment', c.w.scope.organizationId);
    const recorded = await paymentsAs(c, c.userId).record(
      {
        lines: [{ kind: 'tds', fiscalPeriodId: c.periodId, amount: '150.00' }],
        method: 'bank_transfer',
        fromBankAccountId: c.w.bankAccountId,
        paidOn: c.periodEnd,
        proofDocumentIds: [proof],
      },
      randomUUID(),
    );
    await payoutsAs(c, c.approverId).confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    await h.postAll(c.w);
    const dayBefore = new Date(`${c.periodEnd}T00:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const before = dayBefore.toISOString().slice(0, 10);
    expect((await h.tieOuts(c.w, before)).find((t) => t.key === 'T8')?.difference).toBe('0.00');
    expect((await h.tieOuts(c.w, c.periodEnd)).find((t) => t.key === 'T8')?.difference).toBe(
      '0.00',
    );
    await payoutsAs(c, c.approverId).reverseCommand(
      recorded.id,
      { expectedVersion: 2, reason: 'Bounced' },
      randomUUID(),
    );
    await h.postAll(c.w);
    expect((await h.tieOuts(c.w, '2026-12-25')).find((t) => t.key === 'T8')?.difference).toBe(
      '0.00',
    );
    expect((await h.tieOuts(c.w, before)).find((t) => t.key === 'T8')?.difference).toBe('0.00');
  });
});
