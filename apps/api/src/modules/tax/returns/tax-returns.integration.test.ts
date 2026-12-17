// Integration tests of VAT returns (P7 unit F21, S1 to S10 and K1) on a real Postgres, using F07's loader harness
// for the world, books, invoices, bills, posting and tie-outs. Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/tax/returns/tax-returns.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { can } from '../../../platform/authz/can';
import { systemActor, withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness } from '../../gl/loaders/test/harness';
import { CloseCheckRegistry } from '../../gl/periods/close-check.registry';
import { InvoiceVatRegisterService } from '../../invoices/invoice-vat-register.service';
import { VendorBillsService } from '../../payables/bills/vendor-bills.service';
import {
  type TaxReturnError,
  type TaxReturnErrorCode,
  type TaxReturnsService,
} from './tax-returns.service';
import {
  bsOf,
  callerFor,
  createTaxReturnsHelpers,
  principalFor,
  TAX_ACCOUNTANT_PERMS as ACCOUNTANT,
  TAX_FINANCE_PERMS as FINANCE,
  TAX_NOW as NOW,
  TAX_READER_PERMS as READER,
  type TaxPeriodRow as PeriodRow,
  type TaxWorld,
} from './test/harness';
import { vatReturnCloseCheck } from './vat-return-close-check';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const TODAY = '2026-12-20';
const TOMORROW = '2026-12-21';

let h: LoaderHarness;

const M_BS = bsOf('2026-11-25');
const PREV_BS = bsOf('2026-10-25');

const { openWorld, returnsAs, setFiling, setTaxPeriod, proofDoc, auditActions, auditMeta } =
  createTaxReturnsHelpers(() => h, 'tax-returns-test');

function asError(promise: Promise<unknown>): Promise<TaxReturnError> {
  return promise.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (err: unknown) => {
      if (err instanceof Error) return err as TaxReturnError;
      throw err;
    },
  );
}

const bodyOf = (err: TaxReturnError) =>
  err.getResponse() as () => unknown extends never ? never : Record<string, unknown> as {
    code?: TaxReturnErrorCode;
    message?: string;
    details?: Record<string, string | number>;
  };

function periodIn(tw: TaxWorld, bs: typeof M_BS): PeriodRow {
  const row = tw.periods.find((p) => p.periodNo === bs.periodNo);
  if (row === undefined) throw new Error(`period ${bs.name} not seeded`);
  return row;
}

async function openReturn(tw: TaxWorld, bs: typeof M_BS): Promise<string> {
  const period = periodIn(tw, bs);
  const dto = await returnsAs(tw.w, tw.accountant1, ACCOUNTANT).open(
    { kind: 'vat', fiscalPeriodId: period.id },
    randomUUID(),
  );
  return dto.id;
}

async function prepareReturn(
  tw: TaxWorld,
  id: string,
): Promise<ReturnType<TaxReturnsService['get']>> {
  const svc = returnsAs(tw.w, tw.accountant1, ACCOUNTANT);
  const current = await svc.get(id, {});
  const prepared = await svc.prepare(id, { expectedVersion: current.version }, randomUUID());
  return svc.get(prepared.id, {});
}

async function fileReturn(
  tw: TaxWorld,
  id: string,
  proofDocumentId: string,
  filedOn = TODAY,
  reference = 'IRD-2083-08-001',
) {
  const svc = returnsAs(tw.w, tw.finance1, FINANCE);
  const current = await svc.get(id, {});
  return svc.file(
    id,
    {
      expectedVersion: current.version,
      filedOn,
      filingReference: reference,
      proofDocumentId,
    },
    randomUUID(),
  );
}

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

describe('open and prepare', () => {
  it('S1 opens one return per month and refuses a second', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    const svc = returnsAs(tw.w, tw.accountant1, ACCOUNTANT);
    const dto = await svc.open({ kind: 'vat', fiscalPeriodId: period.id }, randomUUID());
    expect(dto.status).toBe('draft');
    expect(dto.revision).toBe(1);
    expect(Object.values(dto.figures).every((v) => v === '0.00')).toBe(true);
    expect(await auditActions(dto.id)).toContain('tax.return.opened');
    const dup = await asError(svc.open({ kind: 'vat', fiscalPeriodId: period.id }, randomUUID()));
    expect(bodyOf(dup).code).toBe('TAX_RETURN_EXISTS');
    expect(bodyOf(dup).details?.taxReturnId).toBe(dto.id);
    await expect(
      svc.open({ kind: 'vat', fiscalPeriodId: period.id }, randomUUID()),
    ).rejects.toMatchObject({ status: 409 });
    expect(can(principalFor(tw.w, tw.reader1, READER), 'tax.return.prepare').allowed).toBe(false);
  });

  it('S2 prepare refuses while documents of the month are not in the books', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    await h.issueInvoice(tw.w, {
      issueDate: period.startDate,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    const id = await openReturn(tw, M_BS);
    const svc = returnsAs(tw.w, tw.accountant1, ACCOUNTANT);
    const block = await asError(svc.prepare(id, { expectedVersion: 1 }, randomUUID()));
    expect(bodyOf(block).code).toBe('TAX_RETURN_UNPOSTED_EVENTS');
    expect(bodyOf(block).details?.count).toBe(1);
    await h.postAll(tw.w);
    const prepared = await svc.prepare(id, { expectedVersion: 1 }, randomUUID());
    expect(prepared.status).toBe('prepared');
    expect(prepared.preparedBy).toBe(tw.accountant1);
    expect(await auditActions(id)).toContain('tax.return.prepared');
  });
});

describe('figures equal the registers', () => {
  it('S3 the prepared figures equal the two registers of the month', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    const prev = periodIn(tw, PREV_BS);
    const inv1 = await h.issueInvoice(tw.w, {
      issueDate: period.startDate,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    await h.issueInvoice(tw.w, {
      currency: 'USD',
      issueDate: period.startDate,
      lines: [{ supplyKind: 'service', taxable: '100.00', vat: '13.00' }],
    });
    await h.issueCreditNote(tw.w, inv1.invoiceId, {
      issueDate: period.startDate,
      lines: [{ supplyKind: 'service', taxable: '200.00', vat: '26.00' }],
    });
    await h.approveBill(tw.w, {
      invoiceDate: period.startDate,
      lines: [{ net: '1000.00', vat: '130.00', creditable: true }],
    });
    await h.approveBill(tw.w, {
      invoiceDate: period.startDate,
      lines: [{ net: '500.00', vat: '65.00', creditable: false }],
    });
    const movedInv = await h.issueInvoice(tw.w, {
      issueDate: prev.startDate,
      lines: [{ supplyKind: 'service', taxable: '300.00', vat: '39.00' }],
    });
    await setTaxPeriod(tw.w, 'invoices', movedInv.invoiceId, period.startDate);
    const movedBill = await h.approveBill(tw.w, {
      invoiceDate: prev.startDate,
      lines: [{ net: '200.00', vat: '26.00', creditable: true }],
    });
    await setTaxPeriod(tw.w, 'vendor_bills', movedBill.billId, period.startDate);
    await h.postAll(tw.w);
    const id = await openReturn(tw, M_BS);
    const dto = await prepareReturn(tw, id);
    const caller = callerFor(tw.w, tw.accountant1, ACCOUNTANT);
    const sales = new InvoiceVatRegisterService(h.db, caller);
    const salesRegister = await sales.register(period.startDate, period.endDate);
    const bills = new VendorBillsService(
      h.db,
      {} as never,
      {} as never,
      {} as never,
      caller,
      () => NOW,
    );
    const purchaseRegister = await bills.vatRegister(period.startDate, period.endDate);
    expect(dto.figures.outputVatNpr).toBe(salesRegister.nprTotal.vatAmount);
    expect(dto.figures.salesTaxableNpr).toBe(salesRegister.nprTotal.taxableAmount);
    expect(dto.figures.inputVatNpr).toBe(purchaseRegister.total.vatAmount);
  });

  it('S4 a late bill moves its input VAT to the tax period return', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    const prev = periodIn(tw, PREV_BS);
    const bill = await h.approveBill(tw.w, {
      invoiceDate: prev.startDate,
      lines: [{ net: '1000.00', vat: '130.00', creditable: true }],
    });
    await setTaxPeriod(tw.w, 'vendor_bills', bill.billId, period.startDate);
    await h.postAll(tw.w);
    const prevId = await openReturn(tw, PREV_BS);
    const prevDto = await prepareReturn(tw, prevId);
    expect(prevDto.figures.inputVatNpr).toBe('0.00');
    const id = await openReturn(tw, M_BS);
    const dto = await prepareReturn(tw, id);
    expect(dto.figures.inputVatNpr).toBe('130.00');
  });

  it('S5 the return shows the ledger beside it', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    await h.issueInvoice(tw.w, {
      issueDate: period.startDate,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    await h.approveBill(tw.w, {
      invoiceDate: period.startDate,
      lines: [{ net: '900.00', vat: '117.00', creditable: true }],
    });
    await h.postAll(tw.w);
    const id = await openReturn(tw, M_BS);
    await prepareReturn(tw, id);
    const fetched = await returnsAs(tw.w, tw.accountant1, ACCOUNTANT).get(id, {});
    expect(fetched.tieOut?.ledgerOutputVatNpr).toBe(fetched.figures.outputVatNpr);
    expect(fetched.tieOut?.ledgerInputVatNpr).toBe(fetched.figures.inputVatNpr);

    const fresh = await openWorld({ books: false });
    const freshPeriod = periodIn(fresh, M_BS);
    await h.issueInvoice(fresh.w, {
      issueDate: freshPeriod.startDate,
      lines: [{ supplyKind: 'service', taxable: '100.00', vat: '13.00' }],
    });
    const freshId = await openReturn(fresh, M_BS);
    const freshDto = await prepareReturn(fresh, freshId);
    expect(freshDto.status).toBe('prepared');
    expect(freshDto.tieOut).toBeNull();
  });
});

describe('file and amend', () => {
  it('S6 filing is refused while switched off, without proof, before preparing and for a future day', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    const prev = periodIn(tw, PREV_BS);
    const id = await openReturn(tw, M_BS);
    await prepareReturn(tw, id);
    const clean = await proofDoc(tw.w, 'tax_return', id);
    const svc = returnsAs(tw.w, tw.finance1, FINANCE);
    const current = await svc.get(id, {});
    const off = await asError(
      svc.file(
        id,
        {
          expectedVersion: current.version,
          filedOn: TODAY,
          filingReference: 'IRD-001',
          proofDocumentId: clean,
        },
        randomUUID(),
      ),
    );
    expect(bodyOf(off).code).toBe('vat_filing_disabled');
    await setFiling(tw.w, true);
    const prevId = await openReturn(tw, PREV_BS);
    const prevProof = await proofDoc(tw.w, 'tax_return', prevId);
    const prevCurrent = await svc.get(prevId, {});
    const draft = await asError(
      svc.file(
        prevId,
        {
          expectedVersion: prevCurrent.version,
          filedOn: TODAY,
          filingReference: 'IRD-002',
          proofDocumentId: prevProof,
        },
        randomUUID(),
      ),
    );
    expect(bodyOf(draft).code).toBe('TAX_RETURN_NOT_PREPARED');
    const future = await asError(
      svc.file(
        id,
        {
          expectedVersion: current.version,
          filedOn: TOMORROW,
          filingReference: 'IRD-001',
          proofDocumentId: clean,
        },
        randomUUID(),
      ),
    );
    expect(bodyOf(future).code).toBe('decided_on_in_future');
    const foreignProof = await proofDoc(tw.w, 'tax_return', prevId);
    const foreign = await asError(
      svc.file(
        id,
        {
          expectedVersion: current.version,
          filedOn: TODAY,
          filingReference: 'IRD-001',
          proofDocumentId: foreignProof,
        },
        randomUUID(),
      ),
    );
    expect(bodyOf(foreign).code).toBe('TAX_RETURN_PROOF_REQUIRED');
    const quarantined = await proofDoc(tw.w, 'tax_return', id, 'quarantined');
    const notClean = await asError(
      svc.file(
        id,
        {
          expectedVersion: current.version,
          filedOn: TODAY,
          filingReference: 'IRD-001',
          proofDocumentId: quarantined,
        },
        randomUUID(),
      ),
    );
    expect(bodyOf(notClean).code).toBe('TAX_RETURN_PROOF_REQUIRED');
    void period;
    void prev;
  });

  it('S7 filing freezes the return and posts the month VAT to settlement', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    await h.issueInvoice(tw.w, {
      issueDate: period.startDate,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    await h.approveBill(tw.w, {
      invoiceDate: period.startDate,
      lines: [{ net: '900.00', vat: '117.00', creditable: true }],
    });
    await h.postAll(tw.w);
    const id = await openReturn(tw, M_BS);
    const prepared = await prepareReturn(tw, id);
    await setFiling(tw.w, true);
    const proof = await proofDoc(tw.w, 'tax_return', id);
    const filed = await fileReturn(tw, id, proof, TODAY, 'IRD-2083-08-001');
    expect(filed.status).toBe('filed');
    expect(filed.filedBy).toBe(tw.finance1);
    const evt = await withTx(h.db, tw.w.scope, systemActor('test'), (tx) =>
      tx.execute<{ event: string; accounting_date: string; payload: unknown }>(sql`
        SELECT event, accounting_date::text AS accounting_date, payload FROM app.posting_events
         WHERE tenant_id = ${tw.w.scope.tenantId}::uuid
           AND organization_id = ${tw.w.scope.organizationId}::uuid
           AND source_type = 'tax_return' AND source_id = ${id}::uuid
           AND event = 'finance.tax_return.filed'`),
    );
    expect(evt.rows).toHaveLength(1);
    expect(evt.rows[0]?.accounting_date).toBe(TODAY);
    const payload = evt.rows[0]?.payload as { components?: { key: string; amountNpr: string }[] };
    expect(payload.components?.find((c) => c.key === 'output_vat')?.amountNpr).toBe(
      prepared.figures.outputVatNpr,
    );
    expect(payload.components?.find((c) => c.key === 'input_vat')?.amountNpr).toBe(
      prepared.figures.inputVatNpr,
    );
    await h.postAll(tw.w);
    const again = await asError(
      returnsAs(tw.w, tw.accountant1, ACCOUNTANT).prepare(
        id,
        { expectedVersion: filed.version },
        randomUUID(),
      ),
    );
    expect(bodyOf(again).code).toBe('invalid_transition');
    const ties = await h.tieOuts(tw.w, period.endDate);
    expect(ties.find((t) => t.key === 'T6')?.difference).toBe('0.00');
    expect(ties.find((t) => t.key === 'T7')?.difference).toBe('0.00');
  });

  it('S8 an amendment is a new revision and replaces the filed one when filed', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    await h.issueInvoice(tw.w, {
      issueDate: period.startDate,
      lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '130.00' }],
    });
    await h.postAll(tw.w);
    const id = await openReturn(tw, M_BS);
    await prepareReturn(tw, id);
    await setFiling(tw.w, true);
    const firstProof = await proofDoc(tw.w, 'tax_return', id);
    const filed = await fileReturn(tw, id, firstProof);
    const amended = await returnsAs(tw.w, tw.finance1, FINANCE).amend(
      id,
      { expectedVersion: filed.version, reason: 'Missed a bill' },
      randomUUID(),
    );
    expect(amended.revision).toBe(2);
    expect(amended.status).toBe('draft');
    const svc = returnsAs(tw.w, tw.finance1, FINANCE);
    expect((await svc.get(id, {})).status).toBe('filed');
    expect(await auditActions(amended.id)).toContain('tax.return.amended');
    expect((await auditMeta(amended.id, 'tax.return.amended')).reason).toBe('Missed a bill');
    await h.approveBill(tw.w, {
      invoiceDate: period.startDate,
      lines: [{ net: '500.00', vat: '65.00', creditable: true }],
    });
    await h.postAll(tw.w);
    const prepared2 = await returnsAs(tw.w, tw.accountant1, ACCOUNTANT).prepare(
      amended.id,
      { expectedVersion: amended.version },
      randomUUID(),
    );
    const secondProof = await proofDoc(tw.w, 'tax_return', amended.id);
    const filed2 = await returnsAs(tw.w, tw.finance1, FINANCE).file(
      amended.id,
      {
        expectedVersion: prepared2.version,
        filedOn: TODAY,
        filingReference: 'IRD-2083-08-002',
        proofDocumentId: secondProof,
      },
      randomUUID(),
    );
    expect(filed2.status).toBe('filed');
    expect((await svc.get(id, {})).status).toBe('amended');
    const reversed = await withTx(h.db, tw.w.scope, systemActor('test'), (tx) =>
      tx.execute<{ event: string }>(sql`
        SELECT event FROM app.posting_events
         WHERE tenant_id = ${tw.w.scope.tenantId}::uuid
           AND organization_id = ${tw.w.scope.organizationId}::uuid
           AND source_type = 'tax_return' AND source_id = ${id}::uuid
           AND event = 'finance.tax_return.reversed'`),
    );
    expect(reversed.rows).toHaveLength(1);
    const old = await svc.get(id, {});
    const late = await asError(
      svc.amend(id, { expectedVersion: old.version, reason: 'Again' }, randomUUID()),
    );
    expect(bodyOf(late).code).toBe('invalid_transition');
  });

  it('S9 export writes an audit row', async () => {
    const tw = await openWorld();
    const id = await openReturn(tw, M_BS);
    const reader = returnsAs(tw.w, tw.accountant1, ACCOUNTANT);
    await reader.get(id, {});
    expect(await auditActions(id)).not.toContain('tax.return.exported');
    const exported = await reader.exportReturn(id);
    expect(exported.revision).toBe(1);
    expect(await auditActions(id)).toContain('tax.return.exported');
  });

  it('S10 the credit carried forward of a filed month is brought into the next', async () => {
    const tw = await openWorld();
    await h.approveBill(tw.w, {
      invoiceDate: periodIn(tw, PREV_BS).startDate,
      lines: [{ net: '400.00', vat: '40.00', creditable: true }],
    });
    await h.postAll(tw.w);
    const prevId = await openReturn(tw, PREV_BS);
    await prepareReturn(tw, prevId);
    await setFiling(tw.w, true);
    const proof = await proofDoc(tw.w, 'tax_return', prevId);
    const filed = await fileReturn(tw, prevId, proof);
    expect(filed.figures.carryForwardNpr).toBe('40.00');
    const id = await openReturn(tw, M_BS);
    const dto = await prepareReturn(tw, id);
    expect(dto.figures.broughtForwardNpr).toBe('40.00');
  });
});

describe('close check', () => {
  it('K1 the close check passes once the month return is prepared', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    const registry = new CloseCheckRegistry();
    registry.register(vatReturnCloseCheck());
    const check = async () =>
      withTx(h.db, tw.w.scope, systemActor('test'), async (tx) => {
        const results = await registry.runAll(tx, tw.w.scope, {
          id: period.id,
          startDate: period.startDate,
          endDate: period.endDate,
        });
        return results.find((r) => r.key === 'vat_return_prepared')?.result;
      });
    const before = await check();
    expect(before).toMatchObject({
      ok: false,
      blockers: 1,
      link: `/tax/vat/${period.id}`,
    });
    const id = await openReturn(tw, M_BS);
    expect(await check()).toMatchObject({ ok: false, blockers: 1, link: `/tax/vat/${period.id}` });
    const prepared = await prepareReturn(tw, id);
    expect(await check()).toEqual({
      ok: true,
      blockers: 0,
      detail: 'The VAT return is prepared',
    });
    await setFiling(tw.w, true);
    const proof = await proofDoc(tw.w, 'tax_return', id);
    await returnsAs(tw.w, tw.finance1, FINANCE).file(
      id,
      {
        expectedVersion: prepared.version,
        filedOn: TODAY,
        filingReference: 'IRD-001',
        proofDocumentId: proof,
      },
      randomUUID(),
    );
    expect(await check()).toEqual({
      ok: true,
      blockers: 0,
      detail: 'The VAT return is filed',
    });
  });

  it('BUG-A3 concurrent open() returns one 201 and one 409 TAX_RETURN_EXISTS (never 500 25P02)', async () => {
    const tw = await openWorld();
    const period = periodIn(tw, M_BS);
    const svc = returnsAs(tw.w, tw.accountant1, ACCOUNTANT);
    const body = { kind: 'vat' as const, fiscalPeriodId: period.id };
    const results = await Promise.allSettled([
      svc.open(body, randomUUID()),
      svc.open(body, randomUUID()),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const err = rejected[0]!.reason as { getStatus?: () => number; getResponse?: () => unknown };
    expect(err.getStatus?.()).toBe(409);
    expect(bodyOf(err as never).code).toBe('TAX_RETURN_EXISTS');
    expect(bodyOf(err as never).details?.taxReturnId).toBe(fulfilled[0]!.value.id);
  });
});
