// Pure rules of the posting rules module (P7 unit F06): the rule set approval workflow, rule validation, DTO mappers.
import {
  type Condition,
  ConditionSchema,
  GL_LINK_OWNERS,
  POSTING_RULE_FACTS,
  type PostingRuleDto,
  type PostingRuleInput,
  type PostingRuleSetDto,
  PostingDimensionKeySchema,
  postingEventType,
} from '@bos/contracts';
import type { postingRules, postingRuleSets } from '@bos/db';

export type PostingRuleRow = typeof postingRules.$inferSelect;
export type PostingRuleSetRow = typeof postingRuleSets.$inferSelect;

/** Copy of GL_RULE_SET_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts; workflow-seed-parity.test.ts pins it. */
export const GL_RULE_SET_WORKFLOW_SPEC: unknown = {
  documentType: 'gl_rule_set',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves a new set of posting rules before it becomes active',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

const LINK_PURPOSES: ReadonlySet<string> = new Set(GL_LINK_OWNERS.flatMap((o) => o.purposes));
const FACTS: ReadonlySet<string> = new Set(POSTING_RULE_FACTS);

/** The first problem of one rule, or undefined; `earlier` holds the rules before it. */
function problemOf(
  rule: PostingRuleInput,
  earlier: readonly PostingRuleInput[],
  accounts: ReadonlyMap<string, { status: string; isPostable: boolean }>,
): string | undefined {
  const type = postingEventType(rule.eventType);
  if (type === undefined) return `Unknown event type ${rule.eventType}`;
  if (!type.components.some((c) => c.key === rule.componentKey)) {
    return `${rule.componentKey} is not a component of ${rule.eventType}`;
  }
  const { roleKey, linkPurpose, glAccountId } = rule;
  switch (rule.accountSource) {
    case 'role':
      if (roleKey === undefined || linkPurpose !== undefined || glAccountId !== undefined) {
        return 'A role rule names one account role and nothing else';
      }
      break;
    case 'link':
      if (linkPurpose === undefined || roleKey !== undefined || glAccountId !== undefined) {
        return 'A link rule names one link purpose and nothing else';
      }
      if (!LINK_PURPOSES.has(linkPurpose)) return `Unknown link purpose ${linkPurpose}`;
      break;
    case 'fixed': {
      if (glAccountId === undefined || roleKey !== undefined || linkPurpose !== undefined) {
        return 'A fixed rule names one account and nothing else';
      }
      const account = accounts.get(glAccountId);
      if (account === undefined || account.status !== 'active' || !account.isPostable) {
        return 'The account does not exist, is retired or cannot take postings';
      }
      break;
    }
  }
  if (rule.condition !== undefined) {
    const unknown = conditionFields(rule.condition).find((field) => !FACTS.has(field));
    if (unknown !== undefined) return `The condition tests an unknown fact ${unknown}`;
  }
  const repeat = earlier.some(
    (r) =>
      r.eventType === rule.eventType &&
      r.componentKey === rule.componentKey &&
      r.lineNo === rule.lineNo,
  );
  if (repeat) {
    return `Line ${rule.lineNo} of ${rule.componentKey} on ${rule.eventType} is listed twice`;
  }
  return undefined;
}

/** `{}` when every rule is valid; else the first problem of each bad rule, keyed `rules.<index>`. */
export function validateRules(
  rules: readonly PostingRuleInput[],
  accounts: ReadonlyMap<string, { status: string; isPostable: boolean }>,
): Record<string, string> {
  const problems: Record<string, string> = {};
  rules.forEach((rule, i) => {
    const problem = problemOf(rule, rules.slice(0, i), accounts);
    if (problem !== undefined) problems[`rules.${i}`] = problem;
  });
  return problems;
}

export function postingRuleDto(row: PostingRuleRow): PostingRuleDto {
  return {
    id: row.id,
    ruleSetId: row.ruleSetId,
    eventType: row.eventType,
    componentKey: row.componentKey,
    lineNo: row.lineNo,
    side: row.side,
    accountSource: row.accountSource,
    roleKey: row.roleKey,
    linkPurpose: row.linkPurpose,
    glAccountId: row.glAccountId,
    // The columns hold what the API wrote; parsing keeps the DTO's types honest without a cast.
    condition: ConditionSchema.nullable().parse(row.condition),
    carryDimensions: PostingDimensionKeySchema.array().parse(row.carryDimensions),
    memoTemplate: row.memoTemplate,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function postingRuleSetDto(row: PostingRuleSetRow, ruleCount: number): PostingRuleSetDto {
  return {
    id: row.id,
    version: row.version,
    status: row.status,
    effectiveFrom: row.effectiveFrom,
    isExample: row.isExample,
    signoffId: row.signoffId,
    approvalRequestId: row.approvalRequestId,
    createdBy: row.createdBy,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    activatedAt: row.activatedAt?.toISOString() ?? null,
    retiredAt: row.retiredAt?.toISOString() ?? null,
    rowVersion: row.rowVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ruleCount,
  };
}

/** The `field` of every leaf, walking `all` and `any`. */
export function conditionFields(condition: Condition): string[] {
  if ('all' in condition) return condition.all.flatMap(conditionFields);
  if ('any' in condition) return condition.any.flatMap(conditionFields);
  return [condition.field];
}
