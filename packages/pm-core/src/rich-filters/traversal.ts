/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc):
// packages/utils/src/rich-filters/operations/traversal/{core,shared}.ts.
// Modified for Business OS, 2026-12: the traversal mode is a string union instead of an enum.

import type {
  TAllAvailableOperatorsForDisplay,
  TFilterConditionNode,
  TFilterConditionNodeForDisplay,
  TFilterExpression,
  TFilterGroupNode,
  TFilterProperty,
  TFilterValue,
  TSupportedOperators,
} from '../types/rich-filters.js';
import { getGroupChildren, isConditionNode, isGroupNode } from './guards.js';

export type TreeVisitorFn<P extends TFilterProperty, T> = (
  expression: TFilterExpression<P>,
  parent?: TFilterGroupNode<P>,
  depth?: number,
) => T | null;

export const TreeTraversalMode = {
  /** Visit all nodes depth-first. */
  ALL: 'ALL',
  /** Visit only condition nodes. */
  CONDITIONS: 'CONDITIONS',
  /** Visit only group nodes. */
  GROUPS: 'GROUPS',
} as const;

export type TTreeTraversalMode = (typeof TreeTraversalMode)[keyof typeof TreeTraversalMode];

/** Visits nodes depth-first, pre-order, and collects every non-null visitor result. */
export const traverseExpressionTree = <P extends TFilterProperty, T>(
  expression: TFilterExpression<P> | null,
  visitor: TreeVisitorFn<P, T>,
  mode: TTreeTraversalMode = TreeTraversalMode.ALL,
  parent?: TFilterGroupNode<P>,
  depth = 0,
): T[] => {
  if (!expression) return [];
  const results: T[] = [];

  const shouldVisit =
    mode === TreeTraversalMode.ALL ||
    (mode === TreeTraversalMode.CONDITIONS && isConditionNode(expression)) ||
    (mode === TreeTraversalMode.GROUPS && isGroupNode(expression));
  if (shouldVisit) {
    const result = visitor(expression, parent, depth);
    if (result !== null) results.push(result);
  }

  if (isGroupNode(expression)) {
    for (const child of getGroupChildren(expression)) {
      results.push(...traverseExpressionTree(child, visitor, mode, expression, depth + 1));
    }
  }
  return results;
};

export const findNodeById = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
  targetId: string,
): TFilterExpression<P> | null =>
  traverseExpressionTree(expression, (node) => (node.id === targetId ? node : null))[0] ?? null;

/** Groups from the target's parent up to the root, or `null` when the id is not a descendant. */
export const findParentChain = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
  targetId: string,
  currentPath: TFilterGroupNode<P>[] = [],
): TFilterGroupNode<P>[] | null => {
  if (!isGroupNode(expression)) return null;
  const children = getGroupChildren(expression);
  if (children.some((child) => child.id === targetId)) return [expression, ...currentPath];
  for (const child of children) {
    if (isGroupNode(child)) {
      const chain = findParentChain(child, targetId, [expression, ...currentPath]);
      if (chain) return chain;
    }
  }
  return null;
};

export const findImmediateParent = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
  targetId: string,
): TFilterGroupNode<P> | null => findParentChain(expression, targetId)?.[0] ?? null;

export const extractConditions = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
): TFilterConditionNode<P, TFilterValue>[] =>
  traverseExpressionTree(
    expression,
    (node) => (isConditionNode<P, TFilterValue>(node) ? node : null),
    TreeTraversalMode.CONDITIONS,
  );

/** The operator shown for a condition (the community edition has no NOT groups to negate it). */
export const getDisplayOperator = <P extends TFilterProperty>(
  operator: TSupportedOperators,
  _expression: TFilterExpression<P>,
  _conditionId: string,
): TAllAvailableOperatorsForDisplay => operator;

export const extractConditionsWithDisplayOperators = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
): TFilterConditionNodeForDisplay<P, TFilterValue>[] =>
  extractConditions(expression).map((condition) => ({
    ...condition,
    operator: getDisplayOperator(condition.operator, expression, condition.id),
  }));

export const findConditionsByPropertyAndOperator = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
  property: P,
  operator: TAllAvailableOperatorsForDisplay,
): TFilterConditionNodeForDisplay<P, TFilterValue>[] =>
  extractConditionsWithDisplayOperators(expression).filter(
    (condition) => condition.property === property && condition.operator === operator,
  );
