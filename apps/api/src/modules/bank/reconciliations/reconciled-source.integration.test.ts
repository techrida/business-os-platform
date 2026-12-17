import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import {
  bankWorld,
  closeBankWorld,
  seedReconciliationBookLine,
  seedReconciliationGlPair,
  seedReconciliationMatch,
  type BankWorld,
} from '../test/harness';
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
    const { bankGlId, contraGlId } = await seedReconciliationGlPair(tx, world.scope, 'F19-H3');
    const createBookLine = (date: string) =>
      seedReconciliationBookLine(tx, {
        scope: world.scope,
        bankGlId,
        contraGlId,
        sourceType: 'bank_entry',
        sourceId: randomUUID(),
        date,
        direction: 'debit',
        sourcePrefix: 'F19-H3',
      });

    const approvedLineIds = [
      await createBookLine('2026-08-15'),
      await createBookLine('2026-08-31'),
    ];
    const inProgressLineId = await createBookLine('2026-08-31');
    const unmatchedLineId = await createBookLine('2026-08-31');

    for (const [index, lineId] of approvedLineIds.entries()) {
      await seedReconciliationMatch(tx, {
        scope: world.scope,
        bankAccountId: world.bankAccounts.primary,
        journalLineId: lineId,
        asOfDate: index === 0 ? '2026-08-15' : '2026-08-31',
        status: 'approved',
        preparedBy: world.users.accountant,
      });
    }
    await seedReconciliationMatch(tx, {
      scope: world.scope,
      bankAccountId: world.bankAccounts.secondary,
      journalLineId: inProgressLineId,
      asOfDate: '2026-08-31',
      status: 'in_progress',
      preparedBy: world.users.accountant,
    });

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
