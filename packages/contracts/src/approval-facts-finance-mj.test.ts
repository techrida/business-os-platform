import { describe, expect, it } from 'vitest';

import { MANUAL_JOURNAL_KINDS } from './gl/manual-journals.js';
import { APPROVAL_FACTS } from './approval-facts.js';

describe('manual journal approval facts', () => {
  it('lists amount, kind and Founder facts for manual journals', () => {
    const facts = APPROVAL_FACTS.gl_manual_journal ?? [];
    expect(facts.map((fact) => fact.key)).toEqual([
      'amountNpr',
      'kind',
      'requesterIsFounder',
    ]);
    const kind = facts.find((fact) => fact.key === 'kind');
    expect((kind?.options ?? []).map((option) => option.value)).toEqual([
      ...MANUAL_JOURNAL_KINDS,
    ]);
  });
});
