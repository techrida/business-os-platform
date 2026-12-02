// SPDX-License-Identifier: AGPL-3.0-only
// Business OS builder for the `TFilterConditionForBuild` / `TBuildFilterExpressionParams` shapes of
// Plane Community Edition v1.5.1 (cefbcbc) packages/types/src/rich-filters/builder.ts.

import type {
  TExternalFilter,
  TFilterConditionForBuild,
  TFilterExpression,
  TFilterProperty,
  TFilterValue,
  TBuildFilterExpressionParams,
} from '../types/rich-filters.js';
import { createAndGroupNode, createConditionNode } from './nodes.js';
import type { TNodeFactoryOptions } from './nodes.js';
import { getOperatorForPayload } from './operators.js';
import { FilterValidationError, validateFilterCondition } from './validators.js';
import type { TFilterSchema, TFilterValidationIssue } from './validators.js';

export interface TBuildFilterOptions<P extends string = string> extends TNodeFactoryOptions {
  /** Allowed properties. Without it any property is accepted. */
  schema?: TFilterSchema<P>;
}

/**
 * One filter tree from complete conditions: `null` for none, the condition itself for one, an AND
 * group otherwise. Every condition is validated strictly (no empty values, no `null`/`undefined`
 * range bounds, no inverted ranges, no holes in a sparse list); any problem throws
 * `FilterValidationError`.
 */
export const buildFilterExpression = <P extends TFilterProperty, V extends TFilterValue>(
  conditions: readonly TFilterConditionForBuild<P, V>[],
  options: TBuildFilterOptions<P> = {},
): TFilterExpression<P> | null => {
  const issues: TFilterValidationIssue[] = [];
  // An index loop, not flatMap: flatMap skips the holes of a sparse array, which would drop the
  // conditions around them from the filter without a word.
  for (let index = 0; index < conditions.length; index += 1) {
    const path = `conditions[${index}]`;
    const condition = conditions[index];
    if (!(index in conditions) || condition === undefined) {
      issues.push({ path, code: 'invalid-node', message: 'Condition is missing (array hole)' });
      continue;
    }
    issues.push(
      ...validateFilterCondition(
        { ...condition, operator: getOperatorForPayload(condition.operator).operator },
        options.schema ? { schema: options.schema } : {},
        path,
      ),
    );
  }
  if (issues.length > 0) throw new FilterValidationError(issues);
  if (conditions.length === 0) return null;

  const factory: TNodeFactoryOptions =
    options.generateId === undefined ? {} : { generateId: options.generateId };
  const nodes = conditions.map((condition) =>
    createConditionNode(
      {
        property: condition.property,
        operator: getOperatorForPayload(condition.operator).operator,
        value: condition.value,
      },
      factory,
    ),
  );
  const [first] = nodes;
  return nodes.length === 1 && first ? first : createAndGroupNode<P>(nodes, factory);
};

/** `buildFilterExpression`, then the adapter's external form. */
export const buildExternalFilter = <
  P extends TFilterProperty,
  V extends TFilterValue,
  E extends TExternalFilter,
>(
  params: TBuildFilterExpressionParams<P, V, E>,
  options: TBuildFilterOptions<P> = {},
): E => params.adapter.toExternal(buildFilterExpression(params.conditions, options));
