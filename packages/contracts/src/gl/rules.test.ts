// The posting rules bodies (P7 unit F06): the preview body takes exactly one source, rule input is strict, and the
// preview answer parses both branches. Run with: pnpm --filter @bos/contracts exec vitest run src/gl/rules.test.ts
import { describe, expect, it } from 'vitest';

import {
  PostingPreviewBodySchema,
  PostingPreviewDtoSchema,
  PostingRuleInputSchema,
} from './rules.js';

const ID = '00000000-0000-4000-8000-000000000001';
const event = {
  eventType: 'finance.employee_payout.confirmed',
  sourceType: 'employee_payout',
  sourceId: ID,
  accountingDate: '2026-11-09',
  documentDate: '2026-11-09',
  currency: 'NPR',
  fxRate: '1',
  components: [{ key: 'reimbursement', amount: '1500.00', amountNpr: '1500.00' }],
};
const rule = {
  eventType: 'finance.employee_payout.confirmed',
  componentKey: 'reimbursement',
  lineNo: 1,
  side: 'debit',
  accountSource: 'role',
  roleKey: 'ar_control',
  carryDimensions: [],
};

describe('posting rule and preview bodies', () => {
  it('preview body takes exactly one of event and postingEventId; rule input is strict', () => {
    expect(PostingPreviewBodySchema.safeParse({ event }).success).toBe(true);
    expect(PostingPreviewBodySchema.safeParse({ postingEventId: ID, ruleSetId: ID }).success).toBe(
      true,
    );
    expect(PostingPreviewBodySchema.safeParse({ event, postingEventId: ID }).success).toBe(false);
    expect(PostingPreviewBodySchema.safeParse({ ruleSetId: ID }).success).toBe(false);
    expect(PostingPreviewBodySchema.safeParse({ postingEventId: ID, extra: 1 }).success).toBe(
      false,
    );

    expect(PostingRuleInputSchema.safeParse(rule).success).toBe(true);
    expect(PostingRuleInputSchema.safeParse({ ...rule, priority: 1 }).success).toBe(false);

    const ok = {
      ok: true,
      lines: [
        {
          lineNo: 1,
          accountId: ID,
          accountCode: '1100',
          accountName: 'Receivables',
          side: 'debit',
          amountNpr: '1500.00',
          componentKey: 'reimbursement',
        },
      ],
      totalNpr: '1500.00',
    };
    const failed = {
      ok: false,
      code: 'NO_RULE',
      detail: { eventType: event.eventType, componentKey: 'reimbursement' },
      reason: 'No posting rule',
    };
    expect(PostingPreviewDtoSchema.parse(ok)).toEqual(ok);
    expect(PostingPreviewDtoSchema.parse(failed)).toEqual(failed);
  });
});
