// Pure helpers of the workflow rule builder: which conditions it can show, defaults, and the checks before saving.
import {
  MONEY_LIMITS,
  workflowAmountIssue,
  type ApprovalFact,
  type ApprovalFactKind,
  type Condition,
  type ConditionOp,
} from '@bos/contracts';

import { withoutTrailingZeros } from '../format';

/** One test of a fact: the leaf form of Condition. */
export type ConditionLeaf = Extract<Condition, { field: string }>;

/** A path into the spec, in the form zod issues use, for example ['rules', 0, 'when', 'all', 1]. */
export type ConditionPath = (string | number)[];

export interface ConditionIssue {
  path: (string | number)[];
  message: string;
}

/** The comparisons the builder offers per kind. `user` facts are not tested in conditions. */
export const OPS_BY_KIND: Readonly<Record<ApprovalFactKind, readonly ConditionOp[]>> = {
  money: ['gt', 'gte', 'lt', 'lte', 'eq', 'neq'],
  number: ['gt', 'gte', 'lt', 'lte', 'eq', 'neq'],
  percent: ['gt', 'gte', 'lt', 'lte', 'eq', 'neq'],
  boolean: ['eq', 'neq'],
  text: ['eq', 'neq'],
  choice: ['eq', 'neq', 'in'],
  user: [],
};

export const CONDITION_OP_LABEL: Readonly<Record<ConditionOp, string>> = {
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  eq: 'equals',
  neq: 'does not equal',
  in: 'is one of',
};

/** For a yes-or-no fact the comparison reads "is" / "is not". */
export const BOOLEAN_OP_LABEL: Readonly<Record<'eq' | 'neq', string>> = { eq: 'is', neq: 'is not' };

/** Groups nest at most this deep below the top group (0 = the top group). "Add group" is offered while depth < this. */
export const MAX_GROUP_DEPTH = 2;

/**
 * A fact that may be missing (null) on a request, mapped to the yes-or-no fact that says it is there. The engine
 * throws on a missing fact (apps/api/src/modules/approvals/conditions.ts:45-47), so a test of the first must come
 * after "<second> equals Yes" in the same "all of these" group, where the engine stops at the first false child.
 */
export const GUARDED_FACTS: Readonly<Record<string, string>> = {
  marginPct: 'marginKnown',
  amountNpr: 'amountKnown',
};

/** Copied from apps/api/src/modules/approvals/conditions.ts:19. */
const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/;

function isDecimal(value: unknown): boolean {
  return (
    (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'string' && DECIMAL_TEXT.test(value))
  );
}

export function builderFacts(facts: readonly ApprovalFact[]): ApprovalFact[] {
  return facts.filter((f) => f.kind !== 'user');
}

export function personFacts(facts: readonly ApprovalFact[]): ApprovalFact[] {
  return facts.filter((f) => f.kind === 'user');
}

/** Why the builder cannot show `condition`, or null when it can. */
export function conditionFits(condition: Condition, facts: readonly ApprovalFact[]): string | null {
  if ('all' in condition || 'any' in condition) {
    const children = 'all' in condition ? condition.all : condition.any;
    for (const child of children) {
      const reason = conditionFits(child, facts);
      if (reason !== null) return reason;
    }
    return null;
  }
  const { field, op, value } = condition;
  const fact = facts.find((f) => f.key === field);
  if (fact === undefined)
    return `the fact "${field}" is not in the fact list of this document type`;
  if (fact.kind === 'user') {
    return `the fact "${field}" names a person, which a condition cannot test in the builder`;
  }
  if (!OPS_BY_KIND[fact.kind].includes(op)) {
    return `the comparison "${op}" cannot be used with the fact "${field}"`;
  }
  switch (fact.kind) {
    case 'money':
    case 'number':
    case 'percent':
      if (!isDecimal(value)) return `the value of "${field}" is not a number`;
      // The number boxes cannot hold a minus sign, so a value below zero could not be typed back in.
      return Number(value) < 0
        ? `the value of "${field}" is below zero, which the builder cannot show`
        : null;
    case 'boolean':
      return typeof value === 'boolean' ? null : `the value of "${field}" is not yes or no`;
    case 'text':
      return typeof value === 'string' ? null : `the value of "${field}" is not text`;
    case 'choice': {
      const allowed = (fact.options ?? []).map((o) => o.value);
      const fits =
        op === 'in'
          ? Array.isArray(value) && value.every((v) => allowed.includes(v))
          : typeof value === 'string' && allowed.includes(value);
      return fits ? null : `the value of "${field}" is not one of its choices`;
    }
  }
}

/** Money values as plain decimal text (as the old threshold row read them); everything else as it is. */
export function normalizeCondition(
  condition: Condition,
  facts: readonly ApprovalFact[],
): Condition {
  if ('all' in condition) return { all: condition.all.map((c) => normalizeCondition(c, facts)) };
  if ('any' in condition) return { any: condition.any.map((c) => normalizeCondition(c, facts)) };
  const fact = facts.find((f) => f.key === condition.field);
  if (fact?.kind !== 'money') return condition;
  if (typeof condition.value === 'number') return { ...condition, value: String(condition.value) };
  if (typeof condition.value === 'string') {
    return { ...condition, value: withoutTrailingZeros(condition.value, MONEY_LIMITS.scale) };
  }
  return condition;
}

export function defaultLeaf(fact: ApprovalFact): ConditionLeaf {
  switch (fact.kind) {
    case 'money':
    case 'number':
    case 'percent':
      return { field: fact.key, op: 'gt', value: '' };
    case 'boolean':
      return { field: fact.key, op: 'eq', value: true };
    case 'text':
      return { field: fact.key, op: 'eq', value: '' };
    case 'choice':
      return { field: fact.key, op: 'eq', value: fact.options?.[0]?.value ?? '' };
    case 'user':
      throw new Error('A person fact cannot be tested in a condition');
  }
}

export function newLeaf(facts: readonly ApprovalFact[]): ConditionLeaf | null {
  const first = builderFacts(facts)[0];
  return first === undefined ? null : defaultLeaf(first);
}

export function changeLeafOp(leaf: ConditionLeaf, op: ConditionOp): ConditionLeaf {
  let value = leaf.value;
  if (op === 'in' && !Array.isArray(leaf.value)) {
    value = typeof leaf.value === 'string' && leaf.value !== '' ? [leaf.value] : [];
  } else if (op !== 'in' && Array.isArray(leaf.value)) {
    value = leaf.value[0] ?? '';
  }
  return { field: leaf.field, op, value };
}

/** The guard issue for `leaf` at `path`, or null when its fact is not guarded or the facts lack either key. */
function guardIssue(
  leaf: ConditionLeaf,
  facts: readonly ApprovalFact[],
  path: ConditionPath,
): ConditionIssue | null {
  const guardKey = GUARDED_FACTS[leaf.field];
  if (guardKey === undefined) return null;
  const fact = facts.find((f) => f.key === leaf.field);
  const guard = facts.find((f) => f.key === guardKey);
  if (fact === undefined || guard === undefined) return null;
  return {
    path: [...path, 'field'],
    message: `${fact.label} can be missing. Add "${guard.label}" equals Yes before it in the same "all of these" group.`,
  };
}

/**
 * `established` holds the guard facts already known true wherever `condition` is evaluated: those tested equal to Yes
 * earlier in an enclosing "all of these" group. Inside an "any of these" group an earlier sibling proves nothing.
 */
function valueIssues(
  condition: Condition,
  facts: readonly ApprovalFact[],
  path: ConditionPath,
  established: ReadonlySet<string>,
): ConditionIssue[] {
  if ('all' in condition || 'any' in condition) {
    const key = 'all' in condition ? 'all' : 'any';
    const children = 'all' in condition ? condition.all : condition.any;
    const issues: ConditionIssue[] = [];
    const known = new Set(established);
    children.forEach((child, j) => {
      const at = [...path, key, j];
      issues.push(...valueIssues(child, facts, at, known));
      if (!('field' in child)) return;
      if (key === 'all' && child.op === 'eq' && child.value === true) known.add(child.field);
      const guardKey = GUARDED_FACTS[child.field];
      if (guardKey === undefined || known.has(guardKey)) return;
      const issue = guardIssue(child, facts, at);
      if (issue !== null) issues.push(issue);
    });
    return issues;
  }
  const fact = facts.find((f) => f.key === condition.field);
  if (fact === undefined) return [];
  const at = [...path, 'value'];
  const { op, value } = condition;
  switch (fact.kind) {
    case 'money': {
      const message = workflowAmountIssue(value);
      return message === null ? [] : [{ path: at, message }];
    }
    case 'number':
    case 'percent':
      return isDecimal(value) ? [] : [{ path: at, message: 'Enter a number.' }];
    case 'text':
      return typeof value === 'string' && value.trim() === ''
        ? [{ path: at, message: 'Enter a value.' }]
        : [];
    case 'choice':
      if (op === 'in' && Array.isArray(value) && value.length === 0) {
        return [{ path: at, message: 'Choose at least one value.' }];
      }
      if (op !== 'in' && value === '') return [{ path: at, message: 'Choose a value.' }];
      return [];
    case 'boolean':
    case 'user':
      return [];
  }
}

/** The checks a save makes beyond WorkflowWriteSpecSchema, for a rule's whole `when` the builder can show. */
export function conditionValueIssues(
  condition: Condition,
  facts: readonly ApprovalFact[],
  path: ConditionPath,
): ConditionIssue[] {
  const issues = valueIssues(condition, facts, path, new Set());
  if ('field' in condition) {
    const issue = guardIssue(condition, facts, path);
    if (issue !== null) issues.push(issue);
  }
  return issues;
}
