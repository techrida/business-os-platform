// The pure engine steps (P7 unit F06): rule matching, the facts a condition may test, balancing with the rounding
// tolerance, and the plain words of each exception.
import type { PostingComponent, PostingEventV2 } from '@bos/contracts';
import { parseMoney } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import {
  balanceLines,
  buildDraftLines,
  exceptionReason,
  ruleFacts,
  type RuleRow,
} from './rule-evaluator';

const TEST_EVENT = 'finance.vendor_credit_note.posted';
const ACCOUNT_ID = '0b0b0b0b-0000-4000-8000-000000000001';
const BANK_ID = '0b0b0b0b-0000-4000-8000-000000000002';
const PARTY_ID = '0b0b0b0b-0000-4000-8000-000000000003';

function event(components: PostingComponent[]): PostingEventV2 {
  return {
    eventType: TEST_EVENT,
    sourceType: 'vendor_credit_note',
    sourceId: '0b0b0b0b-0000-4000-8000-000000000009',
    accountingDate: '2026-08-17',
    documentDate: '2026-08-17',
    documentNumber: 'VCN-1',
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'vendor', id: PARTY_ID },
    components,
  };
}

function rule(over: Partial<RuleRow>): RuleRow {
  return {
    eventType: TEST_EVENT,
    componentKey: 'expense',
    lineNo: 1,
    side: 'debit',
    accountSource: 'role',
    roleKey: 'ar_control',
    linkPurpose: null,
    glAccountId: null,
    condition: null,
    carryDimensions: [],
    memoTemplate: null,
    ...over,
  };
}

const comp = (
  key: string,
  amount: string,
  extra: Partial<PostingComponent> = {},
): PostingComponent => ({
  key,
  amount,
  amountNpr: amount,
  ...extra,
});

describe('rule matching and facts', () => {
  it('each matching rule writes one line; a component with no matching rule is NO_RULE', () => {
    const rules = [
      rule({ componentKey: 'expense', lineNo: 2, side: 'credit', roleKey: 'vat_output' }),
      rule({ componentKey: 'expense', lineNo: 1, side: 'debit', roleKey: 'ar_control' }),
      rule({
        componentKey: 'expense',
        lineNo: 3,
        roleKey: 'rounding',
        condition: { field: 'hasLink', op: 'eq', value: true },
      }),
      rule({
        componentKey: 'grni_clearing',
        lineNo: 1,
        side: 'credit',
        roleKey: 'revenue_services',
      }),
    ];
    const built = buildDraftLines(
      event([comp('expense', '113.00'), comp('grni_clearing', '100.00')]),
      rules,
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.lines.map((l) => [l.componentKey, l.side, l.account])).toEqual([
      ['expense', 'debit', { kind: 'role', roleKey: 'ar_control' }],
      ['expense', 'credit', { kind: 'role', roleKey: 'vat_output' }],
      ['grni_clearing', 'credit', { kind: 'role', roleKey: 'revenue_services' }],
    ]);
    expect(built.lines.map((l) => l.amountNpr)).toEqual(['113.00', '113.00', '100.00']);

    const missing = buildDraftLines(
      event([comp('expense', '113.00'), comp('vat_input', '13.00')]),
      rules,
    );
    expect(missing).toEqual({
      ok: false,
      code: 'NO_RULE',
      detail: { eventType: TEST_EVENT, componentKey: 'vat_input' },
    });

    const unknownFact = buildDraftLines(event([comp('vat_input', '13.00')]), [
      rule({ componentKey: 'vat_input', condition: { field: 'nope', op: 'eq', value: 'x' } }),
    ]);
    expect(unknownFact).toMatchObject({ ok: false, code: 'NO_RULE' });
  });

  it('facts are set for every component and link self resolves to the account', () => {
    const linked = comp('expense', '50.00', {
      link: { ownerType: 'gl_account', ownerId: ACCOUNT_ID },
    });
    const plain = comp('grni_clearing', '50.00');
    const e = event([linked, plain]);
    expect(ruleFacts(e, linked)).toEqual({
      linkOwnerType: 'gl_account',
      hasLink: true,
      currency: 'NPR',
      partyKind: 'vendor',
      sourceType: 'vendor_credit_note',
    });
    expect(ruleFacts({ ...e, party: undefined }, plain)).toEqual({
      linkOwnerType: 'none',
      hasLink: false,
      currency: 'NPR',
      partyKind: 'none',
      sourceType: 'vendor_credit_note',
    });

    const selfRule = rule({ accountSource: 'link', roleKey: null, linkPurpose: 'self' });
    const self = buildDraftLines(event([linked]), [selfRule]);
    expect(self.ok && self.lines[0]?.account).toEqual({ kind: 'account', glAccountId: ACCOUNT_ID });

    const bank = comp('expense', '50.00', {
      link: { ownerType: 'company_bank_account', ownerId: BANK_ID },
    });
    const bankRule = rule({ accountSource: 'link', roleKey: null, linkPurpose: 'bank' });
    const viaLink = buildDraftLines(event([bank]), [bankRule]);
    expect(viaLink.ok && viaLink.lines[0]?.account).toEqual({
      kind: 'link',
      ownerType: 'company_bank_account',
      ownerId: BANK_ID,
      purpose: 'bank',
    });

    expect(buildDraftLines(event([comp('expense', '50.00')]), [bankRule])).toEqual({
      ok: false,
      code: 'NO_ACCOUNT',
      detail: { eventType: TEST_EVENT, componentKey: 'expense', linkPurpose: 'bank' },
    });
  });
});

describe('balance and rounding tolerance', () => {
  it('balance: exact, within tolerance gives a rounding line, beyond is a signed difference', () => {
    const lines = (debit: string, credit: string) => [
      { side: 'debit' as const, amountNpr: debit },
      { side: 'credit' as const, amountNpr: credit },
    ];
    expect(balanceLines(lines('100.00', '100.00'), '0.05')).toEqual({
      ok: true,
      totalNpr: '100.00',
      rounding: null,
    });
    expect(balanceLines(lines('100.03', '100.00'), '0.05')).toEqual({
      ok: true,
      totalNpr: '100.03',
      rounding: { side: 'credit', amountNpr: '0.03' },
    });
    expect(balanceLines(lines('100.06', '100.00'), '0.05')).toEqual({
      ok: false,
      differenceNpr: '0.06',
    });
    expect(balanceLines(lines('100.00', '100.04'), '0.05')).toEqual({
      ok: true,
      totalNpr: '100.04',
      rounding: { side: 'debit', amountNpr: '0.04' },
    });
    expect(balanceLines(lines('100.00', '100.06'), '0.05')).toEqual({
      ok: false,
      differenceNpr: '-0.06',
    });
  });
});
