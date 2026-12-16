// Guards on the approval fact list (approval-facts.ts): the shape every unit that adds rows must meet, and the choice
// values that must follow what each document sends at submit.
import { describe, expect, it } from 'vitest';

import { APPROVAL_FACTS, ApprovalFactsResponseSchema } from './approval-facts.js';
import { CURRENCIES } from './money.js';
import { PO_APPROVED_BANDS } from './procurement.js';
import { BUDGET_KINDS } from './projects/budgets.js';
import { CHANGE_REQUEST_PRICING } from './projects/change-requests.js';

describe('APPROVAL_FACTS', () => {
  it.each(Object.entries(APPROVAL_FACTS))(
    'keys are unique within each document type (%s)',
    (_, list) => {
      const keys = list.map((f) => f.key);
      expect(new Set(keys).size).toBe(keys.length);
    },
  );

  it('a choice fact has options and no other fact has them', () => {
    for (const list of Object.values(APPROVAL_FACTS)) {
      for (const fact of list) {
        const hasOptions = Array.isArray(fact.options) && fact.options.length > 0;
        expect(hasOptions, fact.key).toBe(fact.kind === 'choice');
        const values = (fact.options ?? []).map((o) => o.value);
        expect(new Set(values).size, fact.key).toBe(values.length);
      }
    }
  });

  it.each([
    ['po_amendment', 'approvedBand', PO_APPROVED_BANDS],
    ['project_budget', 'budgetKind', BUDGET_KINDS],
    ['change_request', 'pricing', CHANGE_REQUEST_PRICING],
    ['tax_invoice', 'currency', CURRENCIES],
  ] as const)('choice options match the values the submit sends (%s %s)', (type, key, expected) => {
    const fact = (APPROVAL_FACTS[type] ?? []).find((f) => f.key === key);
    expect((fact?.options ?? []).map((o) => o.value)).toEqual([...expected]);
  });

  it('the response schema accepts the whole list', () => {
    expect(ApprovalFactsResponseSchema.safeParse({ facts: APPROVAL_FACTS }).success).toBe(true);
  });

  it('AF1 payroll run facts are action and kind', () => {
    const facts = APPROVAL_FACTS.payroll_run ?? [];
    expect(facts.map((fact) => fact.key)).toEqual(['action', 'kind']);
    for (const fact of facts) expect(fact.kind).toBe('choice');
  });
});
