import {
  GL_ACCOUNT_ROLE_KEYS,
  GL_LINK_OWNERS,
  POSTING_DIMENSION_KEYS,
  POSTING_RULE_FACTS,
  PostingRuleInputSchema,
  type Condition,
  type PostingRuleInput,
} from '@bos/contracts';
import { expect } from 'vitest';

const conditionFields = (condition: Condition): string[] => {
  if ('all' in condition) return condition.all.flatMap(conditionFields);
  if ('any' in condition) return condition.any.flatMap(conditionFields);
  return [condition.field];
};

export const rulesForComponent = (
  rules: readonly PostingRuleInput[],
  eventType: string,
  componentKey: string,
): PostingRuleInput[] =>
  rules.filter((rule) => rule.eventType === eventType && rule.componentKey === componentKey);

export function assertRulesParse(rules: readonly PostingRuleInput[]): void {
  for (const rule of rules) {
    expect(
      () => PostingRuleInputSchema.parse(rule),
      `${rule.eventType}.${rule.componentKey} line ${rule.lineNo}`,
    ).not.toThrow();
  }
}

export function assertDeclaredReferences(rules: readonly PostingRuleInput[]): void {
  const roles = new Set<string>(GL_ACCOUNT_ROLE_KEYS);
  const purposes = new Set<string>(GL_LINK_OWNERS.flatMap((owner) => [...owner.purposes]));
  const dimensions = new Set<string>(POSTING_DIMENSION_KEYS);
  const facts = new Set<string>(POSTING_RULE_FACTS);
  for (const rule of rules) {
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
}

export function assertSequentialLineNos(rules: readonly PostingRuleInput[]): void {
  const lineNos = new Map<string, number[]>();
  for (const rule of rules) {
    const key = `${rule.eventType}.${rule.componentKey}`;
    lineNos.set(key, [...(lineNos.get(key) ?? []), rule.lineNo]);
  }
  for (const [key, numbers] of lineNos) {
    expect(
      [...numbers].sort((a, b) => a - b),
      key,
    ).toEqual(numbers.map((_, index) => index + 1));
  }
}
