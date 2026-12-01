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
 * range bounds, no inverted ranges); any problem throws `FilterValidationError`.
 */
export const buildFilterExpression = <P extends TFilterProperty, V extends TFilterValue>(
  conditions: readonly TFilterConditionForBuild<P, V>[],
  options: TBuildFilterOptions<P> = {},
): TFilterExpression<P> | null => {
  const issues: TFilterValidationIssue[] = conditions.flatMap((condition, index) =>
    validateFilterCondition(
      { ...condition, operator: getOperatorForPayload(condition.operator).operator },
      options.schema ? { schema: options.schema as TFilterSchema } : {},
      `conditions[${index}]`,
    ),
  );
  if (issues.length > 0) throw new FilterValidationError(issues);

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
  if (!first) return null;
  return nodes.length === 1 ? first : createAndGroupNode<P>(nodes, factory);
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
