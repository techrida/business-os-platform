// The default posting rule template (P7 unit F07): tests R1 to R7 of the unit's section 11. They read the F01
// registry, the account roles, the link owners' purposes, the dimension keys and the rule facts, so no rule can
// name a component, role, link purpose, dimension or fact that nothing declares.
import {
  FINANCE_POSTING_EVENTS,
  GL_ACCOUNT_ROLE_KEYS,
  GL_LINK_OWNERS,
  POSTING_DIMENSION_KEYS,
  POSTING_RULE_FACTS,
  PostingRuleInputSchema,
  postingEventType,
  type Condition,
  type PostingEventType,
  type PostingRuleInput,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { DEFAULT_POSTING_RULES, postingRuleTemplate } from './default-rules';
import { OTHER_LANE_POSTING_RULES } from './other-lanes';

const FINANCE_EVENTS: readonly PostingEventType[] = FINANCE_POSTING_EVENTS;

/** The events the engine posts as the swap of another journal, so they carry no rules. */
const REVERSALS = new Set(
  FINANCE_EVENTS.flatMap((event) => (event.reversedBy === undefined ? [] : [event.reversedBy])),
);

/** Every fact a condition tests, at any depth. */
const conditionFields = (condition: Condition): string[] => {
  if ('all' in condition) return condition.all.flatMap(conditionFields);
  if ('any' in condition) return condition.any.flatMap(conditionFields);
  return [condition.field];
};

const rulesFor = (eventType: string, componentKey: string): PostingRuleInput[] =>
  DEFAULT_POSTING_RULES.filter(
    (rule) => rule.eventType === eventType && rule.componentKey === componentKey,
  );

describe('the default posting rules', () => {
  it('R1 every rule parses as a posting rule input', () => {
    for (const rule of DEFAULT_POSTING_RULES) {
      expect(
        () => PostingRuleInputSchema.parse(rule),
        `${rule.eventType}.${rule.componentKey} line ${rule.lineNo}`,
      ).not.toThrow();
    }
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
          rulesFor(event.eventType, component.key).length,
          `${event.eventType}.${component.key}`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it('R4 roles, link purposes, dimensions and condition facts are all declared', () => {
    const roles = new Set<string>(GL_ACCOUNT_ROLE_KEYS);
    const purposes = new Set<string>(GL_LINK_OWNERS.flatMap((owner) => [...owner.purposes]));
    const dimensions = new Set<string>(POSTING_DIMENSION_KEYS);
    const facts = new Set<string>(POSTING_RULE_FACTS);
    for (const rule of DEFAULT_POSTING_RULES) {
      const where = `${rule.eventType}.${rule.componentKey} line ${rule.lineNo}`;
      if (rule.roleKey !== undefined) expect(roles.has(rule.roleKey), where).toBe(true);
      if (rule.linkPurpose !== undefined) expect(purposes.has(rule.linkPurpose), where).toBe(true);
      for (const dimension of rule.carryDimensions) {
        expect(dimensions.has(dimension), where).toBe(true);
      }
      if (rule.condition !== undefined) {
        for (const field of conditionFields(rule.condition)) {
          expect(facts.has(field), where).toBe(true);
        }
      }
    }
  });

  it('R5 line numbers are unique and start at 1 per component', () => {
    const lineNos = new Map<string, number[]>();
    for (const rule of DEFAULT_POSTING_RULES) {
      const key = `${rule.eventType}.${rule.componentKey}`;
      lineNos.set(key, [...(lineNos.get(key) ?? []), rule.lineNo]);
    }
    for (const [key, numbers] of lineNos) {
      const expected = numbers.map((_, index) => index + 1);
      expect(
        [...numbers].sort((a, b) => a - b),
        key,
      ).toEqual(expected);
    }
  });

  it("R6 the template is the defaults followed by the other lanes' rules", () => {
    expect(postingRuleTemplate()).toEqual([...DEFAULT_POSTING_RULES, ...OTHER_LANE_POSTING_RULES]);
    expect(OTHER_LANE_POSTING_RULES).toHaveLength(50);
  });

  it('R7 ships 126 rules and none for a reversal event', () => {
    expect(DEFAULT_POSTING_RULES).toHaveLength(126);
    for (const rule of DEFAULT_POSTING_RULES) {
      expect(REVERSALS.has(rule.eventType), rule.eventType).toBe(false);
    }
  });
});
