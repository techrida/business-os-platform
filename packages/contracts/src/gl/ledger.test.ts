// Unit tests of the ledger core value lists (P7 unit F03): the literal lists, their schemas, and the package root
// re-export. Run with: pnpm --filter @bos/contracts exec vitest run src/gl/ledger.test.ts
import { describe, expect, it } from 'vitest';

import * as root from '../index.js';
import {
  CASH_FLOW_TAGS,
  CashFlowTagSchema,
  GL_ACCOUNT_STATUSES,
  GlAccountStatusSchema,
  JOURNAL_TYPES,
  JournalTypeSchema,
} from './ledger.js';

describe('ledger core value lists', () => {
  it('pins the three ledger core value lists and their schemas', () => {
    const lists = [
      [GL_ACCOUNT_STATUSES, GlAccountStatusSchema, ['active', 'retired']],
      [CASH_FLOW_TAGS, CashFlowTagSchema, ['operating', 'investing', 'financing', 'cash']],
      [
        JOURNAL_TYPES,
        JournalTypeSchema,
        [
          'system',
          'manual',
          'opening',
          'reversal',
          'revaluation',
          'depreciation',
          'payroll',
          'closing',
        ],
      ],
    ] as const;
    for (const [list, schema, expected] of lists) {
      expect([...list]).toEqual(expected);
      for (const value of list) {
        expect(schema.safeParse(value).success, value).toBe(true);
      }
      expect(schema.safeParse('other').success).toBe(false);
    }
  });

  it('exports the ledger core lists from the package root', () => {
    expect(root.JOURNAL_TYPES).toBe(JOURNAL_TYPES);
    expect(root.CASH_FLOW_TAGS).toBe(CASH_FLOW_TAGS);
    expect(root.GL_ACCOUNT_STATUSES).toBe(GL_ACCOUNT_STATUSES);
  });
});
