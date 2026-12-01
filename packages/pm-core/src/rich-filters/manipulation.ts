/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc):
// packages/utils/src/rich-filters/operations/manipulation/core.ts.
// Modified for Business OS, 2026-12: `addAndCondition` and `updateNodeInExpression` return new trees
// instead of mutating their input (Plane pushed into `children` and used `Object.assign`); an update
// that would give a condition a malformed value throws `FilterValidationError`; `replaceNodeInExpression`
// returns the input unchanged when no node has the target id; no console output.

import type {
  TFilterConditionPayload,
  TFilterExpression,
  TFilterProperty,
  TFilterValue,
} from '../types/rich-filters.js';
import { isAndGroupNode, isConditionNode, isGroupNode } from './guards.js';
import { createAndGroupNode } from './nodes.js';
import type { TNodeFactoryOptions } from './nodes.js';
import { transformExpressionTree } from './transformation.js';
import { findNodeById } from './traversal.js';
import { assertConditionValueShape } from './validators.js';

/** `expression AND condition`; appends to an existing top-level AND group. */
export const addAndCondition = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
  condition: TFilterExpression<P>,
  options: TNodeFactoryOptions = {},
): TFilterExpression<P> => {
  if (!expression) return condition;
  if (isGroupNode(expression) && isAndGroupNode(expression)) {
    return { ...expression, children: [...expression.children, condition] };
  }
  return createAndGroupNode([expression, condition], options);
};

/** Replaces the node with `targetId`. With no match the result equals the input. */
export const replaceNodeInExpression = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
  targetId: string,
  replacement: TFilterExpression<P>,
): TFilterExpression<P> => {
  // Without a match the tree is returned untouched: the transform below would otherwise still unwrap
  // a one-child group and drop its id.
  if (findNodeById(expression, targetId) === null) return expression;
  const result = transformExpressionTree(expression, (node) => ({
    expression: node.id === targetId ? replacement : node,
    shouldNotify: false,
  }));
  return result.expression ?? expression;
};

/**
 * Applies `updates` to the condition with `targetId` and returns the new tree. A group with that id is
 * left as it is.
 */
export const updateNodeInExpression = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
  targetId: string,
  updates: Partial<TFilterConditionPayload<P, TFilterValue>>,
): TFilterExpression<P> => {
  const updateNode = (node: TFilterExpression<P>): TFilterExpression<P> => {
    if (node.id === targetId) {
      if (!isConditionNode<P, TFilterValue>(node)) return node;
      const updated = { ...node, ...updates };
      assertConditionValueShape(updated.operator, updated.value);
      return updated;
    }
    if (isGroupNode(node)) {
      const children = node.children.map(updateNode);
      return children.every((child, index) => child === node.children[index])
        ? node
        : { ...node, children };
    }
    return node;
  };
  return updateNode(expression);
};
