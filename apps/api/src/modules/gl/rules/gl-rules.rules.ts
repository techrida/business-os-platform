// Pure rules of the posting rules module (P7 unit F06): the rule set approval workflow, rule validation, DTO mappers.
import type {
  Condition,
  PostingRuleDto,
  PostingRuleInput,
  PostingRuleSetDto,
} from '@bos/contracts';
import type { postingRules, postingRuleSets } from '@bos/db';

export type PostingRuleRow = typeof postingRules.$inferSelect;
export type PostingRuleSetRow = typeof postingRuleSets.$inferSelect;

/** Copy of GL_RULE_SET_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts; workflow-seed-parity.test.ts pins it. */
export const GL_RULE_SET_WORKFLOW_SPEC: unknown = undefined;

export function validateRules(
  _rules: readonly PostingRuleInput[],
  _accounts: ReadonlyMap<string, { status: string; isPostable: boolean }>,
): Record<string, string> {
  throw new Error('not implemented');
}

export function postingRuleDto(_row: PostingRuleRow): PostingRuleDto {
  throw new Error('not implemented');
}

export function postingRuleSetDto(_row: PostingRuleSetRow, _ruleCount: number): PostingRuleSetDto {
  throw new Error('not implemented');
}

export function conditionFields(_condition: Condition): string[] {
  throw new Error('not implemented');
}
