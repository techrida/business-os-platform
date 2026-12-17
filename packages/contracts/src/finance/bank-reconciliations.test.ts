import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  ExcludeStatementLineBodySchema,
  MatchBodySchema,
  StartBankReconciliationBodySchema,
} from './bank-reconciliations.js';

describe('Bank reconciliation contracts', () => {
  it('T1 parses reconciliation bodies strictly', () => {
    const statementLineId = randomUUID();
    const journalLineId = randomUUID();
    const match = {
      expectedVersion: 1,
      statementLineIds: [statementLineId],
      journalLineIds: [journalLineId],
    };
    expect(MatchBodySchema.safeParse({ ...match, journalLineIds: [] }).success).toBe(false);
    expect(MatchBodySchema.safeParse({ ...match, extra: true }).success).toBe(false);

    const excluded = ExcludeStatementLineBodySchema.parse({
      expectedVersion: 1,
      statementLineId,
      reason: '  x  ',
    });
    expect(excluded.reason).toBe('x');
    expect(
      ExcludeStatementLineBodySchema.safeParse({
        expectedVersion: 1,
        statementLineId,
        reason: 'x'.repeat(301),
      }).success,
    ).toBe(false);

    expect(
      StartBankReconciliationBodySchema.safeParse({
        bankAccountId: randomUUID(),
        asOfDate: '2026-11-05',
        statementBalance: '1.234',
      }).success,
    ).toBe(false);
  });
});
