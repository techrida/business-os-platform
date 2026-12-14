import {
  GL_ACCOUNT_ROLES,
  GL_LINK_OWNERS,
  POSTING_DIMENSION_KEYS,
  POSTING_EVENT_TYPES,
  POSTING_RULE_FACTS,
  PostingRuleInputSchema,
  postingEventType,
  type Condition,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { postingRuleTemplate } from './default-rules';
import { OTHER_LANE_POSTING_RULES } from './other-lanes';

const OTHER_EVENTS = POSTING_EVENT_TYPES.filter(
  (event) => event.owner === 'supply' || event.owner === 'people',
);

const conditionFields = (condition: Condition): string[] => {
  if ('all' in condition) return condition.all.flatMap(conditionFields);
  if ('any' in condition) return condition.any.flatMap(conditionFields);
  return [condition.field];
};

const rulesFor = (eventType: string, componentKey: string) =>
  OTHER_LANE_POSTING_RULES.filter(
    (rule) => rule.eventType === eventType && rule.componentKey === componentKey,
  );

describe('other lanes’ default posting rules', () => {
  it('O1 every rule parses as a posting rule input', () => {
    for (const rule of OTHER_LANE_POSTING_RULES) {
      expect(
        () => PostingRuleInputSchema.parse(rule),
        `${rule.eventType}.${rule.componentKey} line ${rule.lineNo}`,
      ).not.toThrow();
    }
  });

  it('O2 every rule names a component its event declares and every event belongs to Supply or People', () => {
    for (const rule of OTHER_LANE_POSTING_RULES) {
      const event = postingEventType(rule.eventType);
      expect(event, rule.eventType).toBeDefined();
      expect(['supply', 'people'], rule.eventType).toContain(event?.owner);
      expect(
        event?.components.map((component) => component.key),
        `${rule.eventType}.${rule.componentKey}`,
      ).toContain(rule.componentKey);
    }
  });

  it('O3 every component of every Supply and People event has a debit and a credit', () => {
    const oneSidedComponents = new Map([
      ['supply.stock.adjusted.opening_from_expense', 'debit'],
      ['supply.stock.adjusted.opening_expense_credit', 'credit'],
    ]);
    const reversals = new Set(
      OTHER_EVENTS.flatMap((event) => (event.reversedBy ? [event.reversedBy] : [])),
    );

    for (const event of OTHER_EVENTS) {
      if (reversals.has(event.eventType)) {
        expect(
          OTHER_LANE_POSTING_RULES.filter((rule) => rule.eventType === event.eventType),
        ).toEqual([]);
        continue;
      }
      for (const component of event.components) {
        const rules = rulesFor(event.eventType, component.key);
        const key = `${event.eventType}.${component.key}`;
        const onlySide = oneSidedComponents.get(key);
        expect(
          rules.some((rule) => rule.side === 'debit'),
          `${key} has a debit rule`,
        ).toBe(onlySide === undefined || onlySide === 'debit');
        expect(
          rules.some((rule) => rule.side === 'credit'),
          `${key} has a credit rule`,
        ).toBe(onlySide === undefined || onlySide === 'credit');
      }
    }
  });

  it('O4 ships the rule for advances written off', () => {
    expect(rulesFor('people.advance.written_off', 'advance_written_off')).toEqual([
      expect.objectContaining({
        lineNo: 1,
        side: 'debit',
        accountSource: 'role',
        roleKey: 'advance_write_off',
      }),
      expect.objectContaining({
        lineNo: 2,
        side: 'credit',
        accountSource: 'role',
        roleKey: 'employee_advances',
      }),
    ]);
  });

  it('O5 roles, purposes, dimensions, facts and line numbers are declared and unique', () => {
    const roles = new Set(GL_ACCOUNT_ROLES.map((role) => role.key));
    const purposes = new Set(GL_LINK_OWNERS.flatMap((owner) => [...owner.purposes]));
    const dimensions = new Set<string>(POSTING_DIMENSION_KEYS);
    const facts = new Set<string>(POSTING_RULE_FACTS);
    const lineNos = new Map<string, number[]>();

    for (const rule of OTHER_LANE_POSTING_RULES) {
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
      const key = `${rule.eventType}.${rule.componentKey}`;
      lineNos.set(key, [...(lineNos.get(key) ?? []), rule.lineNo]);
    }

    for (const [key, numbers] of lineNos) {
      expect(
        [...numbers].sort((a, b) => a - b),
        key,
      ).toEqual(numbers.map((_, index) => index + 1));
    }
  });

  it('O6 ships 50 rules and the template ends with them', () => {
    expect(OTHER_LANE_POSTING_RULES).toHaveLength(50);
    expect(postingRuleTemplate().slice(-50)).toEqual(OTHER_LANE_POSTING_RULES);
  });
});
