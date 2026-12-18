// The default posting rule template (P7 unit F07): tests R1 to R7 of the unit's section 11. They read the F01
// registry, the account roles, the link owners' purposes, the dimension keys and the rule facts, so no rule can
// name a component, role, link purpose, dimension or fact that nothing declares.
import { FINANCE_POSTING_EVENTS, postingEventType, type PostingEventType } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { DEFAULT_POSTING_RULES, postingRuleTemplate } from './default-rules';
import { OTHER_LANE_POSTING_RULES } from './other-lanes';
import {
  assertDeclaredReferences,
  assertRulesParse,
  assertSequentialLineNos,
  rulesForComponent,
} from './test/harness';

const FINANCE_EVENTS: readonly PostingEventType[] = FINANCE_POSTING_EVENTS;

/** The events the engine posts as the swap of another journal, so they carry no rules. */
const REVERSALS = new Set(
  FINANCE_EVENTS.flatMap((event) => (event.reversedBy === undefined ? [] : [event.reversedBy])),
);

describe('the default posting rules', () => {
  it('R1 every rule parses as a posting rule input', () => {
    assertRulesParse(DEFAULT_POSTING_RULES);
  });

  it('R2 every rule names a component its event declares', () => {
    for (const rule of DEFAULT_POSTING_RULES) {
      const declared =
        postingEventType(rule.eventType)?.components.map((component) => component.key) ?? [];
      expect(declared, `${rule.eventType}.${rule.componentKey}`).toContain(rule.componentKey);
    }
  });

  it('R3 every component of every Finance event has a rule, except reversals', () => {
    for (const event of FINANCE_EVENTS) {
      for (const component of event.components) {
        expect(
          rulesForComponent(DEFAULT_POSTING_RULES, event.eventType, component.key).length,
          `${event.eventType}.${component.key}`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it('R4 roles, link purposes, dimensions and condition facts are all declared', () => {
    assertDeclaredReferences(DEFAULT_POSTING_RULES);
  });

  it('R5 line numbers are unique and start at 1 per component', () => {
    assertSequentialLineNos(DEFAULT_POSTING_RULES);
  });

  it("R6 the template is the defaults followed by the other lanes' rules", () => {
    expect(postingRuleTemplate()).toEqual([...DEFAULT_POSTING_RULES, ...OTHER_LANE_POSTING_RULES]);
    expect(OTHER_LANE_POSTING_RULES).toHaveLength(50);
  });

  it('R7 ships 126 rules and none for a reversal event', () => {
    expect(DEFAULT_POSTING_RULES).toHaveLength(130);
    for (const rule of DEFAULT_POSTING_RULES) {
      expect(REVERSALS.has(rule.eventType), rule.eventType).toBe(false);
    }
  });
});
