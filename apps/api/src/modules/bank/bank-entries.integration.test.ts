import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { RecordBankEntryBody } from '@bos/contracts';
import {
  bankEntries,
  bankMatchGroups,
  bankMatchItems,
  bankReconciliations,
  companyBankAccounts,
  fiscalPeriods,
  fiscalYears,
  glAccounts,
  glAccountLinks,
  journalLines,
  journals,
  postingEvents,
} from '@bos/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { systemActor, withTx } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
import type { MoneyService } from '../../platform/settings/money.service';
import type { NotifyService } from '../../platform/notify/notify.service';
import { LedgerService } from '../ledger/ledger.service';
import { BankEntriesService } from './bank-entries.service';
import { as, bankWorld, closeBankWorld, type BankWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: BankWorld;
let entries: BankEntriesService;
const notify = { notifyRole: vi.fn(() => Promise.resolve()) } as unknown as NotifyService;

function serviceFor(w: BankWorld): BankEntriesService {
  const money = {
    toNprSnapshot: vi.fn(() =>
      Promise.resolve({
        rate: '1',
        rateSource: 'test',
        rateDate: '2026-12-03',
        amountNpr: '1.00',
      }),
    ),
  } as unknown as MoneyService;
  return new BankEntriesService(
    w.db,
    w.caller,
    new AuditService(w.db),
    new LedgerService(),
    money,
    new NumberingService(),
    notify,
  );
}

beforeAll(async () => {
  world = await bankWorld();
  entries = serviceFor(world);
});

beforeEach(() => {
  as(world, 'accountant');
  vi.clearAllMocks();
});

afterAll(async () => {
  if (world) await closeBankWorld(world);
});

const transfer = (w: BankWorld, over: Partial<RecordBankEntryBody> = {}): RecordBankEntryBody => ({
  kind: 'transfer',
  fromBankAccountId: w.bankAccounts.primary,
  toBankAccountId: w.bankAccounts.secondary,
  amount: '1000.00',
  currency: 'NPR',
  entryDate: '2026-12-03',
  ...over,
});

async function auditCount(entityId: string, action: string): Promise<number> {
  const result = await world.ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function postEvent(entryId: string, type: string) {
  const result = await world.ownerPool.query<{ event: string; payload: Record<string, unknown> }>(
    'SELECT event, payload FROM app.posting_events WHERE source_type = $1 AND source_id = $2 AND event = $3',
    ['bank_entry', entryId, type],
  );
  return result.rows[0];
}

async function matchEntryInSubmittedReconciliation(entryId: string): Promise<void> {
  await withTx(
    world.db,
    world.scope,
    systemActor('f19-bank-entry-reconciliation-test'),
    async (tx) => {
      const tag = randomUUID();
      const [bankGl] = await tx
        .insert(glAccounts)
        .values({
          ...world.scope,
          code: `BANK-RECON-${tag.slice(0, 8)}`,
          name: 'Bank entry reconciliation fixture',
          type: 'asset',
          normalSide: 'debit',
          effectiveFrom: '2000-01-01',
        })
        .returning({ id: glAccounts.id });
      const [contraGl] = await tx
        .insert(glAccounts)
        .values({
          ...world.scope,
          code: `BANK-RECON-CONTRA-${tag.slice(0, 8)}`,
          name: 'Bank entry reconciliation contra fixture',
          type: 'liability',
          normalSide: 'credit',
          effectiveFrom: '2000-01-01',
        })
        .returning({ id: glAccounts.id });
      if (bankGl === undefined || contraGl === undefined) {
        throw new Error('Expected reconciliation GL account fixtures');
      }
      await tx.insert(glAccountLinks).values({
        ...world.scope,
        ownerType: 'company_bank_account',
        ownerId: world.bankAccounts.primary,
        purpose: 'bank',
        glAccountId: bankGl.id,
      });
      const [event] = await tx
        .insert(postingEvents)
        .values({
          ...world.scope,
          sourceType: 'bank_entry',
          sourceId: entryId,
          event: `f19_bank_entry_reconciliation_${tag}`,
          payload: {},
        })
        .returning({ id: postingEvents.id });
      if (event === undefined) throw new Error('Expected bank entry posting event fixture');
      const [journal] = await tx
        .insert(journals)
        .values({
          ...world.scope,
          generation: 1,
          postingEventId: event.id,
          accountingDate: '2026-12-03',
          documentDate: '2026-12-03',
          journalType: 'manual',
          sourceType: 'bank_entry',
          sourceId: entryId,
          sourceNumber: `BE-F19-${tag.slice(0, 8)}`,
          memo: 'Bank entry reconciliation fixture',
          totalNpr: '1000.00',
        })
        .returning({ id: journals.id });
      if (journal === undefined) throw new Error('Expected bank entry journal fixture');
      const [bankLine] = await tx
        .insert(journalLines)
        .values([
          {
            ...world.scope,
            journalId: journal.id,
            lineNo: 1,
            glAccountId: bankGl.id,
            debitNpr: '0.00',
            creditNpr: '1000.00',
            currency: 'NPR',
            amount: '1000.00',
            fxRate: '1',
            accountingDate: '2026-12-03',
            generation: 1,
            memo: null,
          },
          {
            ...world.scope,
            journalId: journal.id,
            lineNo: 2,
            glAccountId: contraGl.id,
            debitNpr: '1000.00',
            creditNpr: '0.00',
            currency: 'NPR',
            amount: '1000.00',
            fxRate: '1',
            accountingDate: '2026-12-03',
            generation: 1,
            memo: null,
          },
        ])
        .returning({ id: journalLines.id });
      if (bankLine === undefined) throw new Error('Expected bank entry bank journal line fixture');
      const [reconciliation] = await tx
        .insert(bankReconciliations)
        .values({
          ...world.scope,
          bankAccountId: world.bankAccounts.primary,
          asOfDate: '2026-12-31',
          statementBalance: '1000.00',
          bookBalance: '1000.00',
          status: 'pending_approval',
          preparedBy: world.users.accountant,
        })
        .returning({ id: bankReconciliations.id });
      if (reconciliation === undefined) throw new Error('Expected pending reconciliation fixture');
      const [group] = await tx
        .insert(bankMatchGroups)
        .values({
          ...world.scope,
          reconciliationId: reconciliation.id,
          createdBy: world.users.accountant,
        })
        .returning({ id: bankMatchGroups.id });
      if (group === undefined) throw new Error('Expected matched group fixture');
      await tx.insert(bankMatchItems).values({
        ...world.scope,
        groupId: group.id,
        journalLineId: bankLine.id,
      });
    },
  );
}

describe('bank reconciliation (P7 F19)', () => {
  it('H2 a bank entry matched in a submitted reconciliation cannot be reversed', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    as(world, 'finance');
    const confirmed = await entries.confirm(
      recorded.id,
      { expectedVersion: recorded.version },
      randomUUID(),
    );
    await matchEntryInSubmittedReconciliation(confirmed.id);

    await expect(
      entries.reverse(
        confirmed.id,
        { expectedVersion: confirmed.version, reason: 'Bank entry is under reconciliation' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'BANK_ENTRY_IN_RECONCILIATION' },
    });
  });
});

describe('bank entries', () => {
  it('E1 records a transfer and tells Finance', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    expect(recorded).toMatchObject({ status: 'recorded', amount: '1000.00', number: null });
    expect(await auditCount(recorded.id, 'bank.entry.recorded')).toBe(1);
    expect(notify.notifyRole).toHaveBeenCalledWith(
      expect.anything(),
      'finance',
      expect.objectContaining({ dedupeKey: `bank_entry:${recorded.id}:recorded` }),
    );
  });

  it('E2 refuses the same account twice or an account in another currency', async () => {
    await expect(
      entries.record(
        transfer(world, { toBankAccountId: world.bankAccounts.primary }),
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 422, response: { code: 'BANK_ENTRY_ACCOUNTS_INVALID' } });
    await expect(
      entries.record(transfer(world, { toBankAccountId: world.bankAccounts.usd }), randomUUID()),
    ).rejects.toMatchObject({ status: 422, response: { code: 'BANK_ENTRY_ACCOUNTS_INVALID' } });
  });

  it("E3 needs the rate's source and date", async () => {
    const body: RecordBankEntryBody = {
      kind: 'bank_charge',
      fromBankAccountId: world.bankAccounts.usd,
      amount: '1000.00',
      currency: 'USD',
      entryDate: '2026-12-03',
      fxRate: '1.25',
    };
    await expect(entries.record(body, randomUUID())).rejects.toMatchObject({
      status: 422,
      response: { code: 'FX_RATE_REQUIRED' },
    });
  });

  it("E4 refuses the recorder's own confirm", async () => {
    as(world, 'finance');
    const madeByFinance = await entries.record(transfer(world), randomUUID());
    await expect(
      entries.confirm(madeByFinance.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject({ status: 403, response: { code: 'self_verification' } });
  });

  it('E5 lets the sole eligible Founder confirm with a reason', async () => {
    const solo = await bankWorld(['founder']);
    try {
      const soloEntries = serviceFor(solo);
      as(solo, 'founder');
      const recorded = await soloEntries.record(transfer(solo), randomUUID());
      await expect(
        soloEntries.confirm(recorded.id, { expectedVersion: 1 }, randomUUID()),
      ).rejects.toMatchObject({ status: 422, response: { code: 'sole_eligible_reason_required' } });
      const confirmed = await soloEntries.confirm(
        recorded.id,
        { expectedVersion: 1, soleEligibleReason: 'Only eligible confirmer today' },
        randomUUID(),
      );
      expect(confirmed).toMatchObject({
        status: 'confirmed',
        soleEligibleReason: 'Only eligible confirmer today',
      });
    } finally {
      await closeBankWorld(solo);
    }
  });

  it('E6 numbers and posts on confirm by a second person', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    as(world, 'finance');
    const confirmed = await entries.confirm(recorded.id, { expectedVersion: 1 }, randomUUID());
    expect(confirmed).toMatchObject({
      status: 'confirmed',
      amountNpr: '1000.00',
    });
    expect(confirmed.number).toMatch(/^BE-\d{4}\/\d{2}-\d{5}$/);
    const event = await postEvent(recorded.id, 'finance.bank_entry.confirmed');
    expect(event?.payload).toMatchObject({
      components: [
        {
          key: 'transfer_out',
          link: { ownerType: 'company_bank_account', ownerId: world.bankAccounts.primary },
        },
        {
          key: 'transfer_in',
          link: { ownerType: 'company_bank_account', ownerId: world.bankAccounts.secondary },
        },
      ],
    });
  });

  it('E7 refuses a second confirm', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    as(world, 'finance');
    await entries.confirm(recorded.id, { expectedVersion: 1 }, randomUUID());
    await expect(
      entries.confirm(recorded.id, { expectedVersion: 2 }, randomUUID()),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'invalid_transition' },
    });
  });

  it('E8 refuses a stale version', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    as(world, 'finance');
    await expect(
      entries.confirm(recorded.id, { expectedVersion: 2 }, randomUUID()),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'conflict' },
    });
  });

  it('E9 reverses a confirmed entry with a reversing event', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    as(world, 'finance');
    const confirmed = await entries.confirm(recorded.id, { expectedVersion: 1 }, randomUUID());
    const reversed = await entries.reverse(
      recorded.id,
      { expectedVersion: confirmed.version, reason: 'Bank posted it twice' },
      randomUUID(),
    );
    expect(reversed).toMatchObject({ status: 'reversed', reversalReason: 'Bank posted it twice' });
    const event = await postEvent(recorded.id, 'finance.bank_entry.reversed');
    expect(event?.payload).toMatchObject({
      reverses: { eventType: 'finance.bank_entry.confirmed', sourceId: recorded.id },
    });
    expect(await auditCount(recorded.id, 'bank.entry.reversed')).toBe(1);
  });

  it('E10 refuses reversing a recorded entry', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    as(world, 'finance');
    await expect(
      entries.reverse(recorded.id, { expectedVersion: 1, reason: 'Not confirmed' }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'invalid_transition' } });
  });

  it('E11 hides entries of a payroll account from people without payroll permission', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    const current = world.caller.current();
    await withTx(world.db, world.scope, current.actor, async (tx) => {
      await tx
        .update(companyBankAccounts)
        .set({
          isPayrollAccount: true,
          payrollMarkedBy: world.users.founder,
          payrollMarkedAt: new Date(),
        })
        .where(eq(companyBankAccounts.id, world.bankAccounts.secondary));
    });
    as(world, 'finance');
    expect(
      (await entries.list({ limit: 25, offset: 0 })).items.some((row) => row.id === recorded.id),
    ).toBe(false);
    await expect(
      entries.confirm(recorded.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject({
      status: 404,
    });
    as(world, 'founder');
    expect(
      (await entries.list({ limit: 25, offset: 0 })).items.some((row) => row.id === recorded.id),
    ).toBe(true);
    await withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
      await tx
        .update(companyBankAccounts)
        .set({ isPayrollAccount: false, payrollMarkedBy: null, payrollMarkedAt: null })
        .where(eq(companyBankAccounts.id, world.bankAccounts.secondary));
    });
  });

  it('E12 refuses a confirm into a closed period and keeps the entry unnumbered', async () => {
    const recorded = await entries.record(transfer(world), randomUUID());
    const closedAt = new Date();
    await withTx(world.db, world.scope, systemActor('bank-entry-period-test'), async (tx) => {
      const [year] = await tx
        .insert(fiscalYears)
        .values({
          ...world.scope,
          label: '2083/84',
          startDate: '2026-07-17',
          endDate: '2027-07-16',
        })
        .returning({ id: fiscalYears.id });
      await tx.insert(fiscalPeriods).values({
        ...world.scope,
        fiscalYearId: year!.id,
        periodNo: 1,
        bsYear: 2083,
        bsMonth: 4,
        name: 'Hard closed test period',
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        status: 'hard_closed',
        softClosedAt: closedAt,
        softClosedBy: world.users.finance,
        hardClosedAt: closedAt,
        hardClosedBy: world.users.finance,
      });
    });
    as(world, 'finance');
    await expect(
      entries.confirm(recorded.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'PERIOD_CLOSED' },
    });
    const [stillRecorded] = await world.db
      .select({ status: bankEntries.status, number: bankEntries.number })
      .from(bankEntries)
      .where(eq(bankEntries.id, recorded.id));
    expect(stillRecorded).toEqual({ status: 'recorded', number: null });
  });
});
