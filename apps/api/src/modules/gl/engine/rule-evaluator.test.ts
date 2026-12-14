// The pure engine steps (P7 unit F06): rule matching, the facts a condition may test, balancing with the rounding
// tolerance, and the plain words of each exception.
import type { PostingComponent, PostingEventV2 } from '@bos/contracts';
import { parseMoney } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import {
  balanceLines,
  buildDraftLines,
  exceptionReason,
  foldEquivalentLines,
  renderMemo,
  ruleFacts,
  sourceFailureOf,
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

/** Deterministic generator (mulberry32) so a failure reproduces from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('any component set balances or fails once', () => {
  it('any component set posts balanced or fails with exactly one code', () => {
    const random = mulberry32(20261205);
    const keys = ['expense', 'grni_clearing', 'vat_input', 'tds'];
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const amount = () => (Math.floor(random() * 9_999_999) + 1).toString().padStart(3, '0');
    const money = () => {
      const cents = amount();
      return `${cents.slice(0, -2)}.${cents.slice(-2)}`;
    };
    let posted = 0;
    let failed = 0;
    let unbalanced = 0;
    for (let i = 0; i < 500; i += 1) {
      const count = 1 + Math.floor(random() * 4);
      const components = keys.slice(0, count).map((key) => comp(key, money()));
      const rules: RuleRow[] = [];
      for (const key of keys) {
        const lines = Math.floor(random() * 3);
        for (let n = 1; n <= lines; n += 1) {
          rules.push(
            rule({ componentKey: key, lineNo: n, side: pick(['debit', 'credit'] as const) }),
          );
        }
      }
      const draft = buildDraftLines(event(components), rules);
      if (!draft.ok) {
        expect(['NO_RULE', 'NO_ACCOUNT']).toContain(draft.code);
        failed += 1;
        continue;
      }
      const result = balanceLines(draft.lines, '0.05');
      if (!result.ok) {
        expect(parseMoney(result.differenceNpr).abs().gt(parseMoney('0.05'))).toBe(true);
        unbalanced += 1;
        continue;
      }
      const sum = (side: 'debit' | 'credit') =>
        [...draft.lines, ...(result.rounding ? [result.rounding] : [])]
          .filter((l) => l.side === side)
          .reduce((total, l) => total.plus(parseMoney(l.amountNpr)), parseMoney('0'));
      expect(sum('debit').toFixed(2)).toBe(sum('credit').toFixed(2));
      expect(sum('debit').toFixed(2)).toBe(result.totalNpr);
      posted += 1;
    }
    expect(posted + failed + unbalanced).toBe(500);
    expect(Math.min(posted, failed, unbalanced)).toBeGreaterThan(0);
  });
});

describe('exception words', () => {
  it('exception words', () => {
    expect(exceptionReason('NO_RULE', { eventType: TEST_EVENT, componentKey: 'vat_input' })).toBe(
      `No posting rule covers vat_input on ${TEST_EVENT}`,
    );
    expect(exceptionReason('NO_RULE', { eventType: TEST_EVENT, nothingToPost: 'true' })).toBe(
      'Nothing to post',
    );
    expect(exceptionReason('NO_ACCOUNT', { roleKey: 'vat_output' })).toBe(
      'The account role vat_output has no account on that date',
    );
    expect(
      exceptionReason('NO_ACCOUNT', { linkPurpose: 'bank', ownerType: 'company_bank_account' }),
    ).toBe('No bank account is linked for company_bank_account');
    expect(exceptionReason('NO_ACCOUNT', { linkPurpose: 'bank' })).toBe(
      'No bank account is linked for this line',
    );
    expect(exceptionReason('NO_ACCOUNT', { glAccountId: ACCOUNT_ID })).toBe(
      'The account on the rule is missing or retired',
    );
    expect(exceptionReason('UNBALANCED', { differenceNpr: '0.10' })).toBe(
      'Debits and credits differ by NPR 0.10',
    );
    expect(exceptionReason('PERIOD_CLOSED', { periodName: 'Shrawan 2083' })).toBe(
      'Shrawan 2083 is hard closed',
    );
    expect(exceptionReason('PERIOD_NOT_SET_UP', { accountingDate: '2026-08-17' })).toBe(
      'No accounting period covers 2026-08-17',
    );
    expect(exceptionReason('SOURCE_MISSING', { originalEventId: 'missing' })).toBe(
      'The document it reverses has no journal yet',
    );
    expect(exceptionReason('SOURCE_MISSING', { eventType: 'invoice_issued' })).toBe(
      'The source document could not be read',
    );
    expect(exceptionReason('SOURCE_MISSING', { cause: 'legacy_order_unproven' })).toBe(
      'NPR consumption cannot be proved (legacy_order_unproven)',
    );
    expect(exceptionReason('POSTING_REFUSED_BY_DATABASE', { cause: 'ZERO_NPR' })).not.toBe(
      exceptionReason('UNBALANCED', { differenceNpr: '0.00' }),
    );
    expect(exceptionReason('EXAMPLE_CONFIG', { eventType: TEST_EVENT })).toBe(
      'Example rules or accounts cannot post to live books',
    );
  });
});

describe('zero NPR preflight', () => {
  const line = (over: Partial<Parameters<typeof foldEquivalentLines>[0][number]> = {}) => ({
    side: 'debit' as const,
    glAccountId: ACCOUNT_ID,
    amountNpr: '0.00',
    amount: '0.01',
    currency: 'USD',
    fxRate: '0.50',
    componentKey: 'ar_settled',
    sourceProvenance: 'alloc:ar_settled',
    memo: null,
    dims: { openItemId: 'item-1' },
    ...over,
  });

  it('combines identical zero-NPR lines and still refuses when the NPR stays zero', () => {
    const folded = foldEquivalentLines([line(), line({ amount: '0.01' })], TEST_EVENT);
    expect(folded).toMatchObject({
      ok: false,
      code: 'POSTING_REFUSED_BY_DATABASE',
      detail: {
        cause: 'ZERO_NPR',
        phase: 'preflight',
        constraint: 'journal_lines_amounts_check',
      },
    });
  });

  it('keeps a combined line once the NPR sum is representable', () => {
    const folded = foldEquivalentLines(
      [line({ amountNpr: '0.00' }), line({ amountNpr: '0.01' })],
      TEST_EVENT,
    );
    expect(folded).toEqual({
      ok: true,
      lines: [line({ amount: '0.02', amountNpr: '0.01' })],
    });
  });

  it('does not fold different provenance into a postable line', () => {
    const folded = foldEquivalentLines(
      [line(), line({ sourceProvenance: 'other', amountNpr: '0.01' })],
      TEST_EVENT,
    );
    expect(folded.ok).toBe(false);
  });

  it('reads a loader source failure and ignores an ordinary event', () => {
    const failure = {
      ok: false as const,
      code: 'SOURCE_MISSING' as const,
      detail: { cause: 'legacy_order_unproven' },
    };
    expect(sourceFailureOf({ sourceFailure: failure })).toEqual(failure);
    expect(sourceFailureOf(event([]))).toBeUndefined();
  });
});

describe('memo text', () => {
  it('memo placeholders take each value literally, once', () => {
    const e = { ...event([]), documentNumber: 'VCN-$&-{sourceType}' };
    expect(
      renderMemo('Credit {documentNumber} ({componentKey})', e, {
        key: 'expense',
        amount: '1.00',
        amountNpr: '1.00',
      }),
    ).toBe('Credit VCN-$&-{sourceType} (expense)');
    expect(renderMemo('  ', e, { key: 'expense', amount: '1.00', amountNpr: '1.00' })).toBeNull();
  });
});

describe('exception words for database refusals', () => {
  it('a database refusal names the constraint, or the error state when there is none', () => {
    expect(
      exceptionReason('POSTING_REFUSED_BY_DATABASE', {
        sqlState: '23503',
        constraint: 'journal_lines_project_fk',
      }),
    ).toBe('The database refused the journal (journal_lines_project_fk)');
    expect(exceptionReason('POSTING_REFUSED_BY_DATABASE', { sqlState: '22003' })).toBe(
      'The database refused the journal (22003)',
    );
  });
});
