// The two example-config sources F06 registers (section 15 choice 9): the chart of accounts and the posting rule sets.
// tax_codes and withholding_codes are F20's.
import type { ExampleConfigSource } from './example-config.registry';

export const glAccountsExampleSource: ExampleConfigSource = {
  table: 'gl_accounts',
  area: 'chart',
  countExample: () => Promise.reject(new Error('not implemented')),
  markReviewed: () => Promise.reject(new Error('not implemented')),
};

export const postingRuleSetsExampleSource: ExampleConfigSource = {
  table: 'posting_rule_sets',
  area: 'posting_rules',
  countExample: () => Promise.reject(new Error('not implemented')),
  markReviewed: () => Promise.reject(new Error('not implemented')),
};
