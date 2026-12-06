// The Finance inbox registry (P7 unit F06): posting rule set approvals are listed under Ledger.
import { describe, expect, it } from 'vitest';

import { FINANCE_INBOX_TYPES } from './finance';

describe('posting rules in the inbox', () => {
  it('the inbox lists posting rule set approvals under Ledger', () => {
    expect(FINANCE_INBOX_TYPES).toContainEqual({
      documentType: 'gl_rule_set',
      label: 'Posting rules',
      chip: 'Ledger',
    });
  });
});
