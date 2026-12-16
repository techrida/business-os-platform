import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  bankMatchGroups,
  bankMatchItems,
  bankReconciliations,
  glAccounts,
  journalLines,
  journals,
  postingEvents,
} from '@bos/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { bankWorld, closeBankWorld, type BankWorld } from '../test/harness';
import { lastReconciledOn, reconciledJournalLineIds } from './reconciled-source';

let world: BankWorld;

beforeAll(async () => {
  world = await bankWorld();
});

afterAll(async () => {
  if (world) await closeBankWorld(world);
});

async function seedReconciliations(): Promise<{
  approvedLineIds: string[];
  inProgressLineId: string;
  unmatchedLineId: string;
}> {
  return withTx(world.db, world.scope, systemActor('f19-reconciled-source-test'), async (tx) => {
    const tag = randomUUID();
    const [bankGl] = await tx
      .insert(glAccounts)
      .values({
        ...world.scope,
        code: `F19-H3-BANK-${tag.slice(0, 8)}`,
        name: 'H3 bank GL',
        type: 'asset',
        normalSide: 'debit',
        effectiveFrom: '2000-01-01',
      })
      .returning({ id: glAccounts.id });
    const [contraGl] = await tx
      .insert(glAccounts)
      .values({
        ...world.scope,
        code: `F19-H3-CONTRA-${tag.slice(0, 8)}`,
        name: 'H3 contra GL',
        type: 'liability',
        normalSide: 'credit',
        effectiveFrom: '2000-01-01',
      })
      .returning({ id: glAccounts.id });
    if (bankGl === undefined || contraGl === undefined) {
      throw new Error('Expected H3 GL fixtures');
    }

    const createBookLine = async (date: string): Promise<string> => {
      const sourceId = randomUUID();
      const [event] = await tx
        .insert(postingEvents)
        .values({
          ...world.scope,
          sourceType: 'bank_entry',
          sourceId,
          event: `f19_h3_book_line_${randomUUID()}`,
          payload: {},
        })
        .returning({ id: postingEvents.id });
      if (event === undefined) throw new Error('Expected H3 posting event fixture');
      const [journal] = await tx
        .insert(journals)
        .values({
          ...world.scope,
          generation: 1,
          postingEventId: event.id,
          accountingDate: date,
          documentDate: date,
          journalType: 'manual',
          sourceType: 'bank_entry',
          sourceId,
          sourceNumber: `F19-H3-${randomUUID().slice(0, 8)}`,
          memo: 'H3 reconciled source fixture',
          totalNpr: '1000.00',
        })
        .returning({ id: journals.id });
      if (journal === undefined) throw new Error('Expected H3 journal fixture');
      const [bankLine] = await tx
        .insert(journalLines)
        .values([
          {
            ...world.scope,
            journalId: journal.id,
            lineNo: 1,
            glAccountId: bankGl.id,
            debitNpr: '1000.00',
            creditNpr: '0.00',
            currency: 'NPR',
            amount: '1000.00',
            fxRate: '1',
            accountingDate: date,
            generation: 1,
            memo: null,
          },
          {
            ...world.scope,
            journalId: journal.id,
            lineNo: 2,
            glAccountId: contraGl.id,
            debitNpr: '0.00',
            creditNpr: '1000.00',
            currency: 'NPR',
            amount: '1000.00',
            fxRate: '1',
            accountingDate: date,
            generation: 1,
            memo: null,
          },
        ])
        .returning({ id: journalLines.id });
      if (bankLine === undefined) throw new Error('Expected H3 bank line fixture');
      return bankLine.id;
    };

    const approvedLineIds = [
      await createBookLine('2026-08-15'),
      await createBookLine('2026-08-31'),
    ];
    const inProgressLineId = await createBookLine('2026-08-31');
    const unmatchedLineId = await createBookLine('2026-08-31');

    const createReconciliation = async (input: {
      bankAccountId: string;
      asOfDate: string;
      approved: boolean;
    }): Promise<string> => {
      const [reconciliation] = await tx
        .insert(bankReconciliations)
        .values({
          ...world.scope,
          bankAccountId: input.bankAccountId,
          asOfDate: input.asOfDate,
          statementBalance: '1000.00',
          bookBalance: '1000.00',
          status: input.approved ? 'approved' : 'in_progress',
          preparedBy: world.users.accountant,
          approvedAt: input.approved ? new Date() : null,
          snapshot: input.approved ? {} : null,
        })
        .returning({ id: bankReconciliations.id });
      if (reconciliation === undefined) throw new Error('Expected H3 reconciliation fixture');
      return reconciliation.id;
    };

    const createMatchedGroup = async (
      reconciliationId: string,
      journalLineId: string,
    ): Promise<void> => {
      const [group] = await tx
        .insert(bankMatchGroups)
        .values({
          ...world.scope,
          reconciliationId,
          status: 'matched',
          createdBy: world.users.accountant,
        })
        .returning({ id: bankMatchGroups.id });
      if (group === undefined) throw new Error('Expected H3 match group fixture');
      await tx.insert(bankMatchItems).values({
        ...world.scope,
        groupId: group.id,
        journalLineId,
      });
    };

    for (const [index, lineId] of approvedLineIds.entries()) {
      const reconciliationId = await createReconciliation({
        bankAccountId: world.bankAccounts.primary,
        asOfDate: index === 0 ? '2026-08-15' : '2026-08-31',
        approved: true,
      });
      await createMatchedGroup(reconciliationId, lineId);
    }
    const inProgressId = await createReconciliation({
      bankAccountId: world.bankAccounts.secondary,
      asOfDate: '2026-08-31',
      approved: false,
    });
    await createMatchedGroup(inProgressId, inProgressLineId);

    return { approvedLineIds, inProgressLineId, unmatchedLineId };
  });
}

describe('reconciled source helpers', () => {
  it('H3 reports reconciled lines and the last reconciled date per account', async () => {
    const { approvedLineIds, inProgressLineId, unmatchedLineId } = await seedReconciliations();

    const result = await withTx(
      world.db,
      world.scope,
      systemActor('f19-reconciled-source-read-test'),
      async (tx) => {
        const reconciledLineIds = await reconciledJournalLineIds(tx, world.scope, [
          ...approvedLineIds,
          inProgressLineId,
          unmatchedLineId,
        ]);
        const lastDates = await lastReconciledOn(tx, world.scope, [
          world.bankAccounts.primary,
          world.bankAccounts.secondary,
        ]);
        const emptyLines = await reconciledJournalLineIds(tx, world.scope, []);
        const emptyDates = await lastReconciledOn(tx, world.scope, []);
        return { reconciledLineIds, lastDates, emptyLines, emptyDates };
      },
    );

    expect([...result.reconciledLineIds].sort()).toEqual([...approvedLineIds].sort());
    expect(result.lastDates.get(world.bankAccounts.primary)).toBe('2026-08-31');
    expect(result.lastDates.has(world.bankAccounts.secondary)).toBe(false);
    expect([...result.emptyLines]).toEqual([]);
    expect([...result.emptyDates]).toEqual([]);
  });
});
