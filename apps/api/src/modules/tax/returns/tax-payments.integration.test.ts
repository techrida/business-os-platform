// Integration tests of tax payments (P7 unit F21, P1 to P7) on a real Postgres, using F07's loader harness and
// real PayoutsService/PayoutReadService/DocumentsService/TaxPaymentsService. Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/tax/returns/tax-payments.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { createCompanyBankAccount, createStaffUser, fiscalPeriods, fiscalYears } from '@bos/db';
import { bsPeriodsOf } from '@bos/locale';
import { ForbiddenException, HttpException } from '@nestjs/common';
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
import { createLoaderHarness, type LoaderHarness, type World } from '../../gl/loaders/test/harness';
import { PayoutReadService } from '../../payouts/payout-read.service';
import { PayoutsService } from '../../payouts/payouts.service';
import { TaxAuthorityPayeeHandler } from './tax-authority-payee.handler';
import {
  TaxPaymentDocumentOwnerPolicy,
  TaxReturnDocumentOwnerPolicy,
  drizzleTaxReturnHeadLoader,
} from './tax-return-owner.policy';
import { TaxReturnReader } from './tax-return.reader';
import { TaxPaymentsService } from './tax-payments.service';
import { TaxReturnsService } from './tax-returns.service';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const NOW = new Date('2026-12-20T04:00:00Z');
const PAID_ON = '2026-11-20';

let h: LoaderHarness;

const BS = bsPeriodsOf('2083/84');
const BS_M = BS.find((p) => p.start <= '2026-11-25' && '2026-11-25' <= p.end)!;

type Perm = Permission;

const ACCOUNTANT: readonly Perm[] = ['tax.register.read', 'tax.return.prepare'];
const FINANCE: readonly Perm[] = [
  'tax.register.read',
  'tax.return.prepare',
  'tax.return.file',
  'payables.payout.record',
  'payables.payout.confirm',
];

interface PeriodRow {
  id: string;
  periodNo: number;
  name: string;
  startDate: string;
  endDate: string;
}

interface TaxWorld {
  w: World;
  period: PeriodRow;
  accountant1: string;
  finance1: string;
  finance2: string;
}

function principalFor(w: World, userId: string, perms: readonly Perm[]): Principal {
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

function callerFor(w: World, userId: string, perms: readonly Perm[]) {
  return {
    current: () => ({
      scope: w.scope,
      actor: {
        kind: 'user' as const,
        id: userId,
        correlationId: 'tax-payments-test',
      } satisfies Actor,
      principal: principalFor(w, userId, perms),
    }),
  };
}

function authzFor(w: World, userId: string, perms: readonly Perm[]) {
  const principal = principalFor(w, userId, perms);
  return {
    assert: (action: Perm, ref?: Parameters<typeof can>[2]) => {
      const d = can(principal, action, ref);
      if (!d.allowed) {
        throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
      }
    },
  };
}

const quietNotify = () => ({
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
});

function documentsFor(w: World, userId: string, perms: readonly Perm[]): DocumentsService {
  const audit = new AuditService(h.db);
  const documents = new DocumentsService(
    h.db,
    {} as never,
    {} as never,
    {} as never,
    authzFor(w, userId, perms) as never,
    audit,
  );
  documents.registerOwner(new TaxReturnDocumentOwnerPolicy(drizzleTaxReturnHeadLoader(h.db)));
  documents.registerOwner(new TaxPaymentDocumentOwnerPolicy());
  return documents;
}

function payoutsAs(w: World, userId: string, perms: readonly Perm[] = FINANCE): PayoutsService {
  const caller = callerFor(w, userId, perms);
  const audit = new AuditService(h.db);
  const documents = documentsFor(w, userId, perms);
  const read = new PayoutReadService(h.db);
  const payouts = new PayoutsService(
    h.db,
    audit,
    authzFor(w, userId, perms) as never,
    caller as never,
    documents,
    new EventsService(),
    h.ledger,
    new MoneyService(h.db, { get: () => Promise.resolve(7) } as never),
    quietNotify() as never,
    new NumberingService(),
    read,
  );
  payouts.registerPayeeHandler(new TaxAuthorityPayeeHandler(h.ledger, () => NOW));
  return payouts;
}

function paymentsAs(
  w: World,
  userId: string,
  perms: readonly Perm[] = FINANCE,
): TaxPaymentsService {
  const caller = callerFor(w, userId, perms);
  const audit = new AuditService(h.db);
  const documents = documentsFor(w, userId, perms);
  const read = new PayoutReadService(h.db);
  const payouts = new PayoutsService(
    h.db,
    audit,
    authzFor(w, userId, perms) as never,
    caller as never,
    documents,
    new EventsService(),
    h.ledger,
    new MoneyService(h.db, { get: () => Promise.resolve(7) } as never),
    quietNotify() as never,
    new NumberingService(),
    read,
  );
  payouts.registerPayeeHandler(new TaxAuthorityPayeeHandler(h.ledger, () => NOW));
  return new TaxPaymentsService(
    h.db,
    audit,
    caller as never,
    documents,
    quietNotify() as never,
    payouts,
    read,
    new TaxReturnReader(),
  );
}

function returnsAs(w: World, userId: string, perms: readonly Perm[]) {
  return new TaxReturnsService(
    h.db,
    new AuditService(h.db),
    callerFor(w, userId, perms) as never,
    new TaxReturnReader(),
    h.ledger,
    h.poster,
    () => NOW,
  );
}

async function errorBody(promise: Promise<unknown>): Promise<{
  status: number;
  body: { code?: string; message?: string; details?: Record<string, unknown> };
}> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof HttpException) {
      return { status: err.getStatus(), body: err.getResponse() as never };
    }
    throw err;
  }
  throw new Error('expected the call to fail');
}

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await h.ownerPool.query<{ action: string }>(
    'SELECT action FROM audit.audit_events WHERE entity_id = $1 ORDER BY id',
    [entityId],
  );
  return rows.map((r) => r.action);
}

async function openWorld(): Promise<TaxWorld> {
  const w = await h.newWorld();
  await h.seedBooks(w);
  const period = await withTx(h.db, w.scope, systemActor('test'), async (tx) => {
    const [year] = await tx
      .insert(fiscalYears)
      .values({
        ...w.scope,
        label: '2083/84',
        startDate: BS[0]!.start,
        endDate: BS[11]!.end,
      })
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
    return rows.sort((a, b) => a.periodNo - b.periodNo).find((r) => r.periodNo === BS_M.periodNo)!;
  });
  const staff = async (role: 'accountant' | 'finance') =>
    (
      await createStaffUser(h.appPool, {
        ...w.scope,
        idpOrgId: w.idpOrgId,
        roleKeys: [role],
      })
    ).userId;
  return {
    w,
    period,
    accountant1: await staff('accountant'),
    finance1: await staff('finance'),
    finance2: await staff('finance'),
  };
}

/** A tax_payment (or other) document with one clean version. */
async function cleanProof(
  w: World,
  ownerType: string = 'tax_payment',
  ownerId: string = w.scope.organizationId,
  status: 'clean' | 'quarantined' = 'clean',
): Promise<string> {
  return withTx(h.db, w.scope, systemActor('test'), async (tx) => {
    const doc = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
      VALUES (${w.scope.tenantId}::uuid, ${w.scope.organizationId}::uuid, ${ownerType}, ${ownerId}::uuid)
      RETURNING id`);
    const id = doc.rows[0]!.id;
    await tx.execute(sql`
      INSERT INTO app.document_versions
        (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes,
         storage_key, status)
      VALUES (${w.scope.tenantId}::uuid, ${w.scope.organizationId}::uuid, ${id}::uuid, 1,
              'slip.pdf', 'application/pdf', 1024, ${`${w.scope.tenantId}/${randomUUID()}`}, ${status})`);
    return id;
  });
}

/** Opens and prepares the month's return from an invoice and bill giving net payable 1170.00. */
async function preparedReturn(tw: TaxWorld): Promise<string> {
  await h.issueInvoice(tw.w, {
    issueDate: tw.period.startDate,
    lines: [{ supplyKind: 'service', taxable: '10000.00', vat: '1300.00' }],
  });
  await h.approveBill(tw.w, {
    invoiceDate: tw.period.startDate,
    lines: [{ net: '1000.00', vat: '130.00', creditable: true }],
  });
  await h.postAll(tw.w);
  const svc = returnsAs(tw.w, tw.accountant1, ACCOUNTANT);
  const opened = await svc.open({ kind: 'vat', fiscalPeriodId: tw.period.id }, randomUUID());
  const prepared = await svc.prepare(opened.id, { expectedVersion: 1 }, randomUUID());
  expect(prepared.figures.netPayableNpr).toBe('1170.00');
  return prepared.id;
}

async function setFiling(w: World, on: boolean): Promise<void> {
  await withTx(h.db, w.scope, systemActor('test'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
      SELECT ${w.scope.tenantId}::uuid, ${w.scope.organizationId}::uuid, 'tax.vat_filing_enabled',
             coalesce(max(version), 0) + 1, ${JSON.stringify(on)}::jsonb
        FROM app.settings
       WHERE tenant_id = ${w.scope.tenantId}::uuid
         AND organization_id = ${w.scope.organizationId}::uuid
         AND key = 'tax.vat_filing_enabled'`);
  });
}

beforeAll(async () => {
  h = await createLoaderHarness(drizzle as never);
});

afterAll(async () => {
  await h?.stop();
});

describe('record a tax payment', () => {
  it('P1 records a VAT payment up to the amount payable', async () => {
    const tw = await openWorld();
    const id = await preparedReturn(tw);
    const proof = await cleanProof(tw.w);
    const service = paymentsAs(tw.w, tw.finance1);
    const first = await service.record(
      {
        lines: [{ kind: 'vat', fiscalPeriodId: tw.period.id, amount: '1000.00' }],
        method: 'bank_transfer',
        fromBankAccountId: tw.w.bankAccountId,
        paidOn: PAID_ON,
        proofDocumentIds: [proof],
      },
      randomUUID(),
    );
    expect(first.payeeKind).toBe('tax_authority');
    expect(first.payeeName).toBe('Inland Revenue Department');
    expect(first.status).toBe('recorded');
    expect(first.lines).toHaveLength(1);
    expect(first.lines[0]).toMatchObject({
      label: `VAT ${tw.period.name}`,
      sourceKind: 'tax_liability',
      taxPaymentId: expect.any(String),
    });
    expect(await auditActions(first.id)).toEqual(
      expect.arrayContaining(['payables.payout.recorded']),
    );
    expect(await auditActions(first.lines[0]!.taxPaymentId!)).toContain('tax.payment.recorded');
    const over = await errorBody(
      service.record(
        {
          lines: [{ kind: 'vat', fiscalPeriodId: tw.period.id, amount: '200.00' }],
          method: 'bank_transfer',
          fromBankAccountId: tw.w.bankAccountId,
          paidOn: PAID_ON,
        },
        randomUUID(),
      ),
    );
    expect(over.status).toBe(409);
    expect(over.body.code).toBe('TAX_PAYMENT_EXCEEDS_LIABILITY');
    expect(over.body.details?.remainingNpr).toBe('170.00');
    void id;
  });

  it('P5 refuses a foreign currency account and a retired one', async () => {
    const tw = await openWorld();
    const dollar = await createCompanyBankAccount(h.appPool, {
      ...tw.w.scope,
      name: 'Dollar',
      currency: 'USD',
    });
    const retired = await createCompanyBankAccount(h.appPool, {
      ...tw.w.scope,
      name: 'Old',
      status: 'retired',
    });
    const service = paymentsAs(tw.w, tw.finance1);
    const foreign = await errorBody(
      service.record(
        {
          lines: [{ kind: 'vat', fiscalPeriodId: tw.period.id, amount: '1.00' }],
          method: 'bank_transfer',
          fromBankAccountId: dollar.id,
          paidOn: PAID_ON,
        },
        randomUUID(),
      ),
    );
    expect(foreign.status).toBe(409);
    expect(foreign.body.code).toBe('PAYOUT_ACCOUNT_CURRENCY');
    const gone = await errorBody(
      service.record(
        {
          lines: [{ kind: 'vat', fiscalPeriodId: tw.period.id, amount: '1.00' }],
          method: 'bank_transfer',
          fromBankAccountId: retired.id,
          paidOn: PAID_ON,
        },
        randomUUID(),
      ),
    );
    expect(gone.status).toBe(422);
    expect(gone.body.code).toBe('BANK_ACCOUNT_INVALID');
  });

  it('P6 two payments at once cannot both pass the cap', async () => {
    const tw = await openWorld();
    await preparedReturn(tw);
    const body = {
      lines: [{ kind: 'vat' as const, fiscalPeriodId: tw.period.id, amount: '1170.00' }],
      method: 'bank_transfer' as const,
      fromBankAccountId: tw.w.bankAccountId,
      paidOn: PAID_ON,
    };
    const results = await Promise.allSettled([
      paymentsAs(tw.w, tw.finance1).record(body, randomUUID()),
      paymentsAs(tw.w, tw.finance1).record(body, randomUUID()),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = (rejected[0] as PromiseRejectedResult).reason as HttpException;
    expect(reason.getStatus()).toBe(409);
    expect((reason.getResponse() as { code?: string }).code).toBe('TAX_PAYMENT_EXCEEDS_LIABILITY');
  });

  it('P4 a TDS payment is capped by the month deducted TDS', async () => {
    const tw = await openWorld();
    await h.approveBill(tw.w, {
      invoiceDate: tw.period.startDate,
      lines: [{ net: '10000.00', vat: '0.00', tds: '150.00', creditable: true }],
    });
    const service = paymentsAs(tw.w, tw.finance1);
    const paid = await service.record(
      {
        lines: [{ kind: 'tds', fiscalPeriodId: tw.period.id, amount: '150.00' }],
        method: 'bank_transfer',
        fromBankAccountId: tw.w.bankAccountId,
        paidOn: PAID_ON,
      },
      randomUUID(),
    );
    expect(paid.payeeKind).toBe('tax_authority');
    const over = await errorBody(
      service.record(
        {
          lines: [{ kind: 'tds', fiscalPeriodId: tw.period.id, amount: '1.00' }],
          method: 'bank_transfer',
          fromBankAccountId: tw.w.bankAccountId,
          paidOn: PAID_ON,
        },
        randomUUID(),
      ),
    );
    expect(over.status).toBe(409);
    expect(over.body.code).toBe('TAX_PAYMENT_EXCEEDS_LIABILITY');
  });
});

describe('confirm and reverse a tax payment', () => {
  async function recordedPayout(tw: TaxWorld): Promise<string> {
    await preparedReturn(tw);
    const proof = await cleanProof(tw.w);
    const recorded = await paymentsAs(tw.w, tw.finance1).record(
      {
        lines: [{ kind: 'vat', fiscalPeriodId: tw.period.id, amount: '1000.00' }],
        method: 'bank_transfer',
        fromBankAccountId: tw.w.bankAccountId,
        paidOn: PAID_ON,
        proofDocumentIds: [proof],
      },
      randomUUID(),
    );
    return recorded.id;
  }

  it('P2 a second person confirms; the payment clears the liability and posts', async () => {
    const tw = await openWorld();
    const id = await recordedPayout(tw);
    const self = await errorBody(
      payoutsAs(tw.w, tw.finance1).confirmCommand(id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(self.status).toBe(403);
    expect(self.body).toMatchObject({ reason: 'separation_of_duties' });
    const detail = await payoutsAs(tw.w, tw.finance2).confirmCommand(
      id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(detail.status).toBe('confirmed');
    expect(detail.number).toMatch(/^PV-/);
    const event = await withTx(h.db, tw.w.scope, systemActor('test'), (tx) =>
      tx.execute<{ payload: unknown }>(sql`
        SELECT payload FROM app.posting_events
         WHERE tenant_id = ${tw.w.scope.tenantId}::uuid
           AND organization_id = ${tw.w.scope.organizationId}::uuid
           AND source_type = 'tax_payout' AND source_id = ${id}::uuid
           AND event = 'finance.tax_payment.confirmed'`),
    );
    expect(event.rows).toHaveLength(1);
    const payload = event.rows[0]?.payload as {
      components?: {
        key: string;
        amountNpr: string;
        link?: { ownerType?: string; ownerId?: string };
      }[];
    };
    const component = payload.components?.find((c) => c.key === 'vat');
    expect(component?.amountNpr).toBe('1000.00');
    expect(component?.link).toEqual({
      ownerType: 'company_bank_account',
      ownerId: tw.w.bankAccountId,
    });
    await h.postAll(tw.w);
    const id2 = await withTx(h.db, tw.w.scope, systemActor('test'), async (tx) => {
      const returnId = (
        await tx.execute<{ id: string }>(sql`
          SELECT id FROM app.tax_returns
           WHERE tenant_id = ${tw.w.scope.tenantId}::uuid
             AND organization_id = ${tw.w.scope.organizationId}::uuid
             AND fiscal_period_id = ${tw.period.id}::uuid AND status = 'prepared'
           LIMIT 1`)
      ).rows[0]!.id;
      return returnId;
    });
    const dto = await returnsAs(tw.w, tw.finance1, FINANCE).get(id2, {});
    expect(dto.paidNpr).toBe('1000.00');
    const remaining = await withTx(h.db, tw.w.scope, systemActor('test'), (tx) =>
      paymentsAs(tw.w, tw.finance1).remaining(tx, tw.w.scope, 'vat', {
        id: tw.period.id,
        name: tw.period.name,
        startDate: tw.period.startDate,
        endDate: tw.period.endDate,
        fiscalYearId: '',
      }),
    );
    expect(remaining).toBe('170.00');
  });

  it('P3 a reversed payment counts as unpaid again', async () => {
    const tw = await openWorld();
    const id = await recordedPayout(tw);
    await payoutsAs(tw.w, tw.finance2).confirmCommand(id, { expectedVersion: 1 }, randomUUID());
    const reversed = await payoutsAs(tw.w, tw.finance2).reverseCommand(
      id,
      { expectedVersion: 2, reason: 'Bounced' },
      randomUUID(),
    );
    expect(reversed.status).toBe('reversed');
    const event = await withTx(h.db, tw.w.scope, systemActor('test'), (tx) =>
      tx.execute<{ event: string }>(sql`
        SELECT event FROM app.posting_events
         WHERE tenant_id = ${tw.w.scope.tenantId}::uuid
           AND organization_id = ${tw.w.scope.organizationId}::uuid
           AND source_type = 'tax_payout' AND source_id = ${id}::uuid
           AND event = 'finance.tax_payment.reversed'`),
    );
    expect(event.rows).toHaveLength(1);
    const returnId = await withTx(h.db, tw.w.scope, systemActor('test'), async (tx) => {
      const row = await tx.execute<{ id: string }>(sql`
        SELECT id FROM app.tax_returns
         WHERE tenant_id = ${tw.w.scope.tenantId}::uuid
           AND organization_id = ${tw.w.scope.organizationId}::uuid
           AND fiscal_period_id = ${tw.period.id}::uuid AND status = 'prepared'
         LIMIT 1`);
      return row.rows[0]!.id;
    });
    expect((await returnsAs(tw.w, tw.finance1, FINANCE).get(returnId, {})).paidNpr).toBe('0.00');
    const again = await paymentsAs(tw.w, tw.finance1).record(
      {
        lines: [{ kind: 'vat', fiscalPeriodId: tw.period.id, amount: '1170.00' }],
        method: 'bank_transfer',
        fromBankAccountId: tw.w.bankAccountId,
        paidOn: PAID_ON,
      },
      randomUUID(),
    );
    expect(again.status).toBe('recorded');
  });
});

describe('tax proof files', () => {
  it('P7 proof files for a return and for a payment', async () => {
    const tw = await openWorld();
    const id = await preparedReturn(tw);
    const service = paymentsAs(tw.w, tw.finance1);
    const created = await service.createProofFile({
      ownerType: 'tax_return',
      taxReturnId: id,
      filename: 'filing.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 1024,
    });
    expect(created.uploadPath).toBe(
      `/v1/tax/proof-files/${created.documentId}/versions/${created.versionId}/content`,
    );
    const doc = await withTx(h.db, tw.w.scope, systemActor('test'), (tx) =>
      tx.execute<{ owner_type: string; owner_id: string }>(sql`
        SELECT owner_type, owner_id::text AS owner_id FROM app.documents WHERE id = ${created.documentId}::uuid`),
    );
    expect(doc.rows[0]).toEqual({ owner_type: 'tax_return', owner_id: id });
    await withTx(h.db, tw.w.scope, systemActor('test'), (tx) =>
      tx.execute(sql`
        INSERT INTO app.document_versions
          (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes,
           storage_key, status)
        VALUES (${tw.w.scope.tenantId}::uuid, ${tw.w.scope.organizationId}::uuid,
                ${created.documentId}::uuid, 2, 'filing.pdf', 'application/pdf', 1024,
                ${`${tw.w.scope.tenantId}/${randomUUID()}`}, 'clean')`),
    );
    await setFiling(tw.w, true);
    const svc = returnsAs(tw.w, tw.finance1, FINANCE);
    const current = await svc.get(id, {});
    await svc.file(
      id,
      {
        expectedVersion: current.version,
        filedOn: '2026-12-20',
        filingReference: 'IRD-001',
        proofDocumentId: created.documentId,
      },
      randomUUID(),
    );
    const afterFile = await errorBody(
      service.createProofFile({
        ownerType: 'tax_return',
        taxReturnId: id,
        filename: 'filing2.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
      }),
    );
    expect(afterFile.status).toBe(409);
    expect(afterFile.body.code).toBe('invalid_transition');
    const paymentProof = await service.createProofFile({
      ownerType: 'tax_payment',
      filename: 'slip.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 1024,
    });
    const payDoc = await withTx(h.db, tw.w.scope, systemActor('test'), (tx) =>
      tx.execute<{ owner_type: string; owner_id: string }>(sql`
        SELECT owner_type, owner_id::text AS owner_id FROM app.documents WHERE id = ${paymentProof.documentId}::uuid`),
    );
    expect(payDoc.rows[0]).toEqual({
      owner_type: 'tax_payment',
      owner_id: tw.w.scope.organizationId,
    });
    const payoutDoc = await cleanProof(tw.w, 'payout', tw.w.scope.organizationId);
    const missed = await errorBody(
      service.receiveProofFile(payoutDoc, randomUUID(), {} as never, 10),
    );
    expect(missed.status).toBe(404);
  });
});
