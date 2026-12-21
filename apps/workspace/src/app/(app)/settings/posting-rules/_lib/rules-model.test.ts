import { describe, expect, it } from 'vitest';

import type { GlAccountDto, PostingRuleDto, PostingRuleSetDto } from '@bos/contracts';

import {
  accountText,
  activeSet,
  conditionText,
  eventTypeLabel,
  postableAccounts,
  shownSet,
  toRuleInput,
} from './rules-model';

const ID = '11111111-1111-4111-8111-111111111111';
const CREATED = '2026-12-15T00:00:00.000Z';

function set(
  id: string,
  status: PostingRuleSetDto['status'],
  effectiveFrom: string | null,
  version = 1,
) {
  return {
    id,
    version,
    status,
    effectiveFrom,
    isExample: false,
    signoffId: null,
    approvalRequestId: null,
    createdBy: ID,
    submittedAt: null,
    activatedAt: null,
    retiredAt: null,
    rowVersion: 1,
    createdAt: CREATED,
    updatedAt: CREATED,
    ruleCount: 0,
  } satisfies PostingRuleSetDto;
}

describe('posting rules model', () => {
  it('picks the shown set and words each rule', () => {
    const active = set('active', 'active', '2026-01-01');
    const latest = set('latest', 'active', '2026-10-01');
    const draft = set('draft', 'draft', null);
    const pending = set('pending', 'pending_approval', null);
    const sets = [draft, pending, latest, active];

    expect(shownSet(sets, undefined)).toBe(draft);
    expect(shownSet([pending, latest], undefined)).toBe(latest);
    expect(shownSet(sets, 'missing')).toBe(draft);
    expect(activeSet(sets)).toBe(latest);
    expect(eventTypeLabel('invoice_issued')).toBe('Invoice issued');
    expect(eventTypeLabel('supply.goods_receipt.confirmed')).toBe('Goods receipt confirmed');
    expect(eventTypeLabel('people.expense_claim.approved')).toBe('Expense claim approved');
    expect(
      accountText(
        { accountSource: 'role', roleKey: 'vat_settlement', linkPurpose: null, glAccountId: null },
        new Map(),
      ),
    ).toBe('Role: VAT payable or refundable');
    expect(
      accountText(
        { accountSource: 'link', roleKey: null, linkPurpose: 'expense', glAccountId: null },
        new Map(),
      ),
    ).toBe('Linked expense account');
    expect(
      accountText(
        { accountSource: 'fixed', roleKey: null, linkPurpose: null, glAccountId: ID },
        new Map([[ID, { code: '2100', name: 'Output VAT' }]]),
      ),
    ).toBe('2100 Output VAT');
    expect(
      accountText(
        { accountSource: 'fixed', roleKey: null, linkPurpose: null, glAccountId: ID },
        new Map(),
      ),
    ).toBe('Account 11111111');
    expect(
      conditionText({
        all: [
          { field: 'hasLink', op: 'eq', value: true },
          { field: 'linkOwnerType', op: 'eq', value: 'company_bank_account' },
        ],
      }),
    ).toBe('hasLink eq true and linkOwnerType eq company_bank_account');
  });

  it('omits empty fields when converting a stored rule to an input', () => {
    const rule = {
      id: ID,
      ruleSetId: ID,
      eventType: 'invoice_issued',
      componentKey: 'vat',
      lineNo: 2,
      side: 'credit',
      accountSource: 'role',
      roleKey: 'vat_output',
      linkPurpose: null,
      glAccountId: null,
      condition: null,
      carryDimensions: [],
      memoTemplate: null,
      createdAt: CREATED,
      updatedAt: CREATED,
    } satisfies PostingRuleDto;
    expect(toRuleInput(rule)).toEqual({
      eventType: 'invoice_issued',
      componentKey: 'vat',
      lineNo: 2,
      side: 'credit',
      accountSource: 'role',
      roleKey: 'vat_output',
      carryDimensions: [],
    });
  });

  it('keeps only active postable accounts in code order', () => {
    const account = (
      id: string,
      code: string,
      status: GlAccountDto['status'],
      isPostable: boolean,
    ) => ({ id, code, name: `Account ${code}`, status, isPostable }) as GlAccountDto;
    expect(
      postableAccounts([
        account(ID, '2200', 'active', true),
        account('22222222-2222-4222-8222-222222222222', '1000', 'active', true),
        account('33333333-3333-4333-8333-333333333333', '1100', 'retired', true),
        account('44444444-4444-4444-8444-444444444444', '1200', 'active', false),
      ]),
    ).toEqual([
      { id: '22222222-2222-4222-8222-222222222222', code: '1000', name: 'Account 1000' },
      { id: ID, code: '2200', name: 'Account 2200' },
    ]);
  });
});
