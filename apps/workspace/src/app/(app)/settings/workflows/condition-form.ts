// Pure helpers of the workflow rule builder: which conditions it can show, defaults, and the checks before saving.
import {
  type ApprovalFact,
  type ApprovalFactKind,
  type Condition,
  type ConditionOp,
} from '@bos/contracts';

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
export const GUARDED_FACTS: Readonly<Record<string, string>> = { marginPct: 'marginKnown' };

const NOT_IMPLEMENTED = 'not implemented';

export function builderFacts(_facts: readonly ApprovalFact[]): ApprovalFact[] {
  throw new Error(NOT_IMPLEMENTED);
}

export function personFacts(_facts: readonly ApprovalFact[]): ApprovalFact[] {
  throw new Error(NOT_IMPLEMENTED);
}

export function conditionFits(_condition: Condition, _facts: readonly ApprovalFact[]): string | null {
  throw new Error(NOT_IMPLEMENTED);
}

export function normalizeCondition(_condition: Condition, _facts: readonly ApprovalFact[]): Condition {
  throw new Error(NOT_IMPLEMENTED);
}

export function defaultLeaf(_fact: ApprovalFact): ConditionLeaf {
  throw new Error(NOT_IMPLEMENTED);
}

export function newLeaf(_facts: readonly ApprovalFact[]): ConditionLeaf | null {
  throw new Error(NOT_IMPLEMENTED);
}

export function changeLeafOp(_leaf: ConditionLeaf, _op: ConditionOp): ConditionLeaf {
  throw new Error(NOT_IMPLEMENTED);
}

export function conditionValueIssues(
  _condition: Condition,
  _facts: readonly ApprovalFact[],
  _path: ConditionPath,
): ConditionIssue[] {
  throw new Error(NOT_IMPLEMENTED);
}
