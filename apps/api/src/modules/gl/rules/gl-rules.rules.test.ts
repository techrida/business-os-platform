// The posting rules module's pure rules (P7 unit F06): rule validation and the workflow spec copy.
import { type PostingRuleInput, PostingRuleInputSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { GL_RULE_SET_WORKFLOW_SPEC as SEEDED_GL_RULE_SET_SPEC } from '../../../../../../tools/seed-zitadel/src/workflow-specs';
import { GL_RULE_SET_WORKFLOW_SPEC, validateRules } from './gl-rules.rules';

const EVENT = 'finance.vendor_credit_note.posted';
const POSTABLE = '00000000-0000-4000-8000-000000000001';
const RETIRED = '00000000-0000-4000-8000-000000000002';
const HEADER = '00000000-0000-4000-8000-000000000003';
const UNKNOWN = '00000000-0000-4000-8000-000000000004';

const ACCOUNTS = new Map([
  [POSTABLE, { status: 'active', isPostable: true }],
  [RETIRED, { status: 'retired', isPostable: true }],
  [HEADER, { status: 'active', isPostable: false }],
]);

/** A role rule on `expense`; an `undefined` in `over` removes that field. */
const rule = (
  lineNo: number,
  over: { [K in keyof PostingRuleInput]?: PostingRuleInput[K] | undefined } = {},
): PostingRuleInput => {
  const merged: Record<string, unknown> = {
    eventType: EVENT,
    componentKey: 'expense',
    lineNo,
    side: 'debit',
    accountSource: 'role',
    roleKey: 'ar_control',
    carryDimensions: [],
    ...over,
  };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return PostingRuleInputSchema.parse(merged);
};

describe('rule validation', () => {
  it('validateRules reports the first problem of each bad rule', () => {
    const rules: PostingRuleInput[] = [
      rule(1),
      rule(2, { eventType: 'finance.nothing.happened' }),
      rule(3, { componentKey: 'bogus', linkPurpose: 'bank' }),
      rule(4, { linkPurpose: 'bank' }),
      rule(5, { accountSource: 'link', roleKey: undefined }),
      rule(6, { accountSource: 'link', roleKey: undefined, linkPurpose: 'moon' }),
      rule(7, { accountSource: 'fixed', glAccountId: POSTABLE }),
      rule(8, { accountSource: 'fixed', roleKey: undefined, glAccountId: RETIRED }),
      rule(9, { accountSource: 'fixed', roleKey: undefined, glAccountId: HEADER }),
      rule(10, { accountSource: 'fixed', roleKey: undefined, glAccountId: UNKNOWN }),
      rule(11, {
        condition: {
          all: [
            { field: 'hasLink', op: 'eq', value: true },
            { any: [{ field: 'colour', op: 'eq', value: 'red' }] },
          ],
        },
      }),
      rule(1),
      rule(12, { accountSource: 'fixed', roleKey: undefined, glAccountId: POSTABLE }),
      rule(13, { accountSource: 'link', roleKey: undefined, linkPurpose: 'bank' }),
    ];
    expect(validateRules(rules, ACCOUNTS)).toEqual({
      'rules.1': 'Unknown event type finance.nothing.happened',
      'rules.2': `bogus is not a component of ${EVENT}`,
      'rules.3': 'A role rule names one account role and nothing else',
      'rules.4': 'A link rule names one link purpose and nothing else',
      'rules.5': 'Unknown link purpose moon',
      'rules.6': 'A fixed rule names one account and nothing else',
      'rules.7': 'The account does not exist, is retired or cannot take postings',
      'rules.8': 'The account does not exist, is retired or cannot take postings',
      'rules.9': 'The account does not exist, is retired or cannot take postings',
      'rules.10': 'The condition tests an unknown fact colour',
      'rules.11': `Line 1 of expense on ${EVENT} is listed twice`,
    });
    expect(validateRules([rule(1), rule(2, { side: 'credit' })], ACCOUNTS)).toEqual({});
  });
});

describe('rule set spec equals the seed copy', () => {
  it('the rule set spec equals the seed copy', () => {
    expect(GL_RULE_SET_WORKFLOW_SPEC).toStrictEqual(SEEDED_GL_RULE_SET_SPEC);
  });
});
