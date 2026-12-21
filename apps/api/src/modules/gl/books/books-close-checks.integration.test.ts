import { randomUUID } from 'node:crypto';

import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openItems } from '@bos/db';
import { systemActor, withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness } from '../loaders/test/harness';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import { BooksCloseChecks } from './books-close-checks';
import { bootBooks } from './test/books-harness';

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

describe('Books close checks', () => {
  it('C1 registers four checks and unposted events block a period', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: '2026-01-01' });
    await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    await bootBooks(h, w);
    const registry = new CloseCheckRegistry();
    const checks = new BooksCloseChecks(registry, h.poster, h.tieOutRegistry);
    checks.onModuleInit();
    const results = await withTx(h.db, w.scope, systemActor('books-close-test'), (tx) =>
      registry.runAll(tx, w.scope, {
        id: randomUUID(),
        startDate: '2026-08-01',
        endDate: '2026-08-31',
      }),
    );
    expect(results.filter((row) => row.registered).map((row) => row.key)).toEqual([
      'unposted_events',
      'posting_exceptions',
      'ar_tie_out',
      'ap_tie_out',
    ]);
    expect(results.find((row) => row.key === 'unposted_events')?.result).toMatchObject({
      ok: false,
      blockers: 1,
      detail: '1 documents are not in the books yet',
    });
    expect(results.find((row) => row.key === 'posting_exceptions')?.result.ok).toBe(true);
  });

  it('C2 receivables and payables tie-outs feed period close', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: '2026-01-01' });
    await withTx(h.db, w.scope, systemActor('books-close-test'), (tx) =>
      tx.insert(openItems).values({
        ...w.scope,
        side: 'receivable',
        direction: 'debit',
        customerPartyId: w.customerId,
        sourceType: 'tax_invoice',
        sourceId: randomUUID(),
        currency: 'NPR',
        amount: '0.01',
        amountNpr: '0.01',
        fxRate: '1.000000',
        documentDate: '2026-08-20',
        createdBy: w.user.id,
      }),
    );
    await bootBooks(h, w);
    const registry = new CloseCheckRegistry();
    const checks = new BooksCloseChecks(registry, h.poster, h.tieOutRegistry);
    checks.onModuleInit();
    const results = await withTx(h.db, w.scope, systemActor('books-close-test'), (tx) =>
      registry.runAll(tx, w.scope, {
        id: randomUUID(),
        startDate: '2026-08-01',
        endDate: '2026-08-31',
      }),
    );
    expect(results.find((row) => row.key === 'ar_tie_out')?.result.ok).toBe(false);
    expect(results.find((row) => row.key === 'ap_tie_out')?.result.ok).toBe(true);
  });
});
