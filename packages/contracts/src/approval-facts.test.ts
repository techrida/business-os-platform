// Guards on the approval fact list (approval-facts.ts): the shape every unit that adds rows must meet, and the choice
// values that must follow what each document sends at submit.
import { describe, expect, it } from 'vitest';

import { APPROVAL_FACTS } from './approval-facts.js';

describe('APPROVAL_FACTS', () => {
  it.each(Object.entries(APPROVAL_FACTS))('keys are unique within each document type (%s)', (_, list) => {
    const keys = list.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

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
});
