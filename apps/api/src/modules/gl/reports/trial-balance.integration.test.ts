import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Dec, moneyToString } from '@bos/money-rules';
import {
  fiscalPeriods,
  fiscalYears,
  glAccounts,
  journalLines,
  journals,
  postingEvents,
  scoped,
} from '@bos/db';

import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlJournalsService } from '../journals/gl-journals.service';
import { AuditService } from '../../../platform/audit/audit.service';
import { type Db } from '../../../platform/db/db.module';
import { withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { TrialBalanceService } from './trial-balance.service';

let harness: LoaderHarness;
let world: World;
let current: World;
let performanceFixture: {
  journalId: string;
  debitAccountId: string;
  creditAccountId: string;
} | null = null;

const principal = {
  get grants() {
    return new Map();
  },
};
const caller = {
  current: () => ({ scope: current.scope, actor: current.user, principal }),
};
const audit = { record: () => Promise.resolve(undefined) } as unknown as AuditService;

beforeAll(async () => {
  harness = await createLoaderHarness(drizzle);
  world = await harness.newWorld();
  current = world;
  await harness.seedBooks(world);
  await harness.issueInvoice(world, {
    issueDate: '2026-07-18',
    lines: [{ supplyKind: 'goods', taxable: '100.00', vat: '13.00' }],
  });
  const outcomes = await harness.postAll(world);
  expect(Object.values(outcomes)).toContain('posted');
});

afterAll(async () => {
  await harness?.stop();
});

describe('trial balance database behavior', () => {
  it('balances debit and credit totals and reconciles account rows to ledger lines', async () => {
    const balance = new TrialBalanceService(
      harness.db,
      caller as never,
      audit,
      harness.poster,
      harness.moduleRef.get(ExampleConfigRegistry),
    );
    const journals = new GlJournalsService(harness.db, caller as never, audit, {} as never);
    const trial = await balance.trialBalance({ asOf: '2026-12-31' });
    expect(trial.totalDebitNpr).toBe(trial.totalCreditNpr);

    const listed = await journals.list({ limit: 100, offset: 0 });
    expect(listed.items.length).toBeGreaterThan(0);
    const detail = await journals.get(listed.items[0]!.id);
    expect(detail.sourceHref).toBe(`/invoices/${detail.sourceId}`);

    for (const row of trial.rows.filter(
      (item) => item.debitNpr !== '0.00' || item.creditNpr !== '0.00',
    )) {
      const ledger = await journals.accountLedger(row.account.id, {
        from: '2026-01-01',
        to: '2026-12-31',
        limit: 100,
        offset: 0,
      });
      const debit = ledger.ledger.lines.reduce((sum, line) => sum.plus(line.debitNpr), new Dec(0));
      const credit = ledger.ledger.lines.reduce(
        (sum, line) => sum.plus(line.creditNpr),
        new Dec(0),
      );
      expect(moneyToString(debit)).toBe(row.debitNpr);
      expect(moneyToString(credit)).toBe(row.creditNpr);
      expect(ledger.ledger.closingNpr).toBe(row.closingNpr);
    }
  });

  it('keeps the statement count fixed as accounts and journal lines grow', async () => {
    let statements = 0;
    const countingDb = drizzle({
      client: harness.appPool,
      logger: { logQuery: () => (statements += 1) },
    }) as unknown as Db;
    const balance = new TrialBalanceService(
      countingDb,
      caller as never,
      audit,
      harness.poster,
      harness.moduleRef.get(ExampleConfigRegistry),
    );
    await balance.trialBalance({ asOf: '2026-12-31' });
    const smallCount = statements;

    await withTx(harness.db, world.scope, world.user, async (tx) => {
      await tx.insert(glAccounts).values(
        Array.from({ length: 200 }, (_, index) => ({
          ...world.scope,
          code: `Q-${String(index).padStart(3, '0')}`,
          name: `Query count ${index}`,
          type: 'asset' as const,
          normalSide: 'debit' as const,
          effectiveFrom: '2000-01-01',
        })),
      );
      const [year] = await tx
        .insert(fiscalYears)
        .values({
          ...world.scope,
          label: '2083/84',
          startDate: '2026-04-14',
          endDate: '2027-04-13',
          createdBy: world.user.id,
        })
        .returning({ id: fiscalYears.id });
      const periodRanges = [
        ['2026-04-14', '2026-05-13'],
        ['2026-05-14', '2026-06-13'],
        ['2026-06-14', '2026-07-13'],
        ['2026-07-14', '2026-08-13'],
        ['2026-08-14', '2026-09-13'],
        ['2026-09-14', '2026-10-13'],
        ['2026-10-14', '2026-11-13'],
        ['2026-11-14', '2026-12-13'],
        ['2026-12-14', '2027-01-13'],
        ['2027-01-14', '2027-02-13'],
        ['2027-02-14', '2027-03-13'],
        ['2027-03-14', '2027-04-13'],
      ];
      await tx.insert(fiscalPeriods).values(
        periodRanges.map(([startDate, endDate], index) => ({
          ...world.scope,
          fiscalYearId: year!.id,
          periodNo: index + 1,
          bsYear: 2083,
          bsMonth: index + 1,
          name: `Period ${index + 1}`,
          startDate: startDate!,
          endDate: endDate!,
        })),
      );
      const accounts = await tx
        .select({ id: glAccounts.id })
        .from(glAccounts)
        .where(scoped(world.scope).where(glAccounts))
        .limit(2);
      if (accounts.length < 2) throw new Error('query-count account fixtures are missing');
      const sourceId = randomUUID();
      const [event] = await tx
        .insert(postingEvents)
        .values({
          ...world.scope,
          sourceType: 'query_count',
          sourceId,
          event: 'fixture',
          createdBy: world.user.id,
          accountingDate: '2026-07-18',
        })
        .returning({ id: postingEvents.id });
      if (!event) throw new Error('query-count posting event was not created');
      const [journal] = await tx
        .insert(journals)
        .values({
          ...world.scope,
          postingEventId: event.id,
          revision: 1,
          accountingDate: '2026-07-18',
          documentDate: '2026-07-18',
          journalType: 'system',
          sourceType: 'query_count',
          sourceId,
          totalNpr: '1000.00',
          postedBy: world.user.id,
          generation: 1,
        })
        .returning({ id: journals.id });
      if (!journal) throw new Error('query-count journal was not created');
      performanceFixture = {
        journalId: journal.id,
        debitAccountId: accounts[0]!.id,
        creditAccountId: accounts[1]!.id,
      };
      await tx.insert(journalLines).values(
        Array.from({ length: 2_000 }, (_, index) => ({
          ...world.scope,
          journalId: journal.id,
          lineNo: index + 1,
          glAccountId: index % 2 === 0 ? accounts[0]!.id : accounts[1]!.id,
          debitNpr: index % 2 === 0 ? '1.00' : '0.00',
          creditNpr: index % 2 === 0 ? '0.00' : '1.00',
          currency: 'NPR',
          amount: '1.00',
          fxRate: '1.000000',
          accountingDate: '2026-07-18',
          generation: 1,
        })),
      );
    });

    statements = 0;
    await balance.trialBalance({ asOf: '2027-04-13' });
    expect(statements).toBe(smallCount);
    expect(statements).toBeLessThanOrEqual(12);
  }, 60_000);

  it('reads 20,000 lines across one fiscal year within 500 ms', async () => {
    if (!performanceFixture) throw new Error('performance fixture was not created');
    await harness.ownerPool.query('ALTER TABLE app.journal_lines DISABLE TRIGGER USER');
    try {
      await harness.ownerPool.query(
        `INSERT INTO app.journal_lines
          (tenant_id, organization_id, journal_id, line_no, gl_account_id, debit_npr, credit_npr,
           currency, amount, fx_rate, accounting_date, generation)
         SELECT $1::uuid, $2::uuid, $3::uuid, line_no,
                CASE WHEN line_no % 2 = 0 THEN $4::uuid ELSE $5::uuid END,
                CASE WHEN line_no % 2 = 0 THEN 1.00 ELSE 0.00 END,
                CASE WHEN line_no % 2 = 0 THEN 0.00 ELSE 1.00 END,
                'NPR', 1.00, 1.000000, '2026-07-18'::date, 1
           FROM generate_series(2001, 20000) AS series(line_no)`,
        [
          world.scope.tenantId,
          world.scope.organizationId,
          performanceFixture.journalId,
          performanceFixture.debitAccountId,
          performanceFixture.creditAccountId,
        ],
      );
    } finally {
      await harness.ownerPool.query('ALTER TABLE app.journal_lines ENABLE TRIGGER USER');
    }
    const balance = new TrialBalanceService(
      harness.db,
      caller as never,
      audit,
      harness.poster,
      harness.moduleRef.get(ExampleConfigRegistry),
    );
    const durations: number[] = [];
    for (let run = 0; run < 3; run++) {
      const started = performance.now();
      await balance.trialBalance({ asOf: '2027-04-13' });
      durations.push(performance.now() - started);
    }
    expect(Math.min(...durations)).toBeLessThan(500);
  }, 60_000);
});
