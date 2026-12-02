/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/utils/src/rich-filters/operations/comparison.ts.
// Modified for Business OS, 2026-12: lodash `compact`/`sortBy`/`isEqual` replaced by plain code with
// the same results (stable sort by the same keys, structural equality).

import { FILTER_NODE_TYPE } from '../types/rich-filters.js';
import type {
  TFilterConditionNode,
  TFilterExpression,
  TFilterGroupNode,
  TFilterProperty,
  TFilterValue,
} from '../types/rich-filters.js';
import { isConditionNode, isGroupNode, processGroupNode } from './guards.js';
import { sanitizeAndStabilizeExpression } from './transformation.js';

type TComparable = Record<string, unknown>;

const createConditionComparable = <P extends TFilterProperty>(
  condition: TFilterConditionNode<P, TFilterValue>,
): TComparable => ({
  type: condition.type,
  property: condition.property,
  operator: condition.operator,
  value: Array.isArray(condition.value) ? condition.value : [condition.value],
});

const sortKey = (child: TComparable): string => {
  if (child.type === FILTER_NODE_TYPE.CONDITION) {
    return `condition_${String(child.property)}_${String(child.operator)}_${JSON.stringify(child.value)}`;
  }
  if (child.type === FILTER_NODE_TYPE.GROUP) {
    const childrenCount = Array.isArray(child.children) ? child.children.length : 0;
    return `group_${String(child.logicalOperator)}_${childrenCount}_${JSON.stringify(child)}`;
  }
  return 'unknown';
};

const createComparableChildren = <P extends TFilterProperty>(
  children: TFilterExpression<P>[],
  baseComparable: TComparable,
): TComparable => {
  const comparables = children
    .map((child) => createExpressionComparable(child))
    .filter((child): child is TComparable => child !== null);
  const sortedChildren = comparables
    .map((child) => ({ child, key: sortKey(child) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ child }) => child);
  return { ...baseComparable, children: sortedChildren };
};

/** A group without ids, children sorted, for order-insensitive comparison. */
export const createGroupComparable = <P extends TFilterProperty>(
  group: TFilterGroupNode<P>,
): TComparable =>
  processGroupNode(group, {
    onAndGroup: (andGroup) =>
      createComparableChildren(andGroup.children, {
        type: group.type,
        logicalOperator: group.logicalOperator,
      }),
  });

/** Any expression without ids, for comparison. */
export const createExpressionComparable = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
): TComparable | null => {
  if (!expression) return null;
  if (isConditionNode(expression)) return createConditionComparable(expression);
  if (isGroupNode(expression)) return createGroupComparable(expression);
  return null;
};

/** Removes conditions without a set value and the groups that leaves empty. */
export const normalizeFilterExpression = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
): TFilterExpression<P> | null => sanitizeAndStabilizeExpression(expression);

const isDeepEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => isDeepEqual(item, b[index]))
    );
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  return (
    aKeys.length === Object.keys(bRecord).length &&
    aKeys.every((key) => Object.hasOwn(bRecord, key) && isDeepEqual(aRecord[key], bRecord[key]))
  );
};

/**
 * Whether two expressions mean the same filter: ids are ignored, empty conditions removed, and AND
 * children compared in any order.
 */
export const deepCompareFilterExpressions = <P extends TFilterProperty>(
  expression1: TFilterExpression<P> | null,
  expression2: TFilterExpression<P> | null,
): boolean => {
  const normalized1 = normalizeFilterExpression(expression1);
  const normalized2 = normalizeFilterExpression(expression2);
  if (!normalized1 && !normalized2) return true;
  if (!normalized1 || !normalized2) return false;
  return isDeepEqual(
    createExpressionComparable(normalized1),
    createExpressionComparable(normalized2),
  );
};
