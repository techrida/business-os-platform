/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc):
// packages/utils/src/rich-filters/operations/transformation/{core,shared}.ts and `unwrapGroupIfNeeded`
// from packages/utils/src/rich-filters/operations/manipulation/core.ts.
// Modified for Business OS, 2026-12: `unwrapGroupIfNeeded` lives here so transformation and
// manipulation no longer import each other.

import type {
  TFilterExpression,
  TFilterGroupNode,
  TFilterProperty,
} from '../types/rich-filters.js';
import { getGroupChildren, isConditionNode, isGroupNode, processGroupNode } from './guards.js';
import { hasValidValue, shouldUnwrapGroup } from './validators.js';

export type TTreeTransformResult<P extends TFilterProperty> = {
  expression: TFilterExpression<P> | null;
  shouldNotify?: boolean;
};

export type TTreeTransformFn<P extends TFilterProperty> = (
  expression: TFilterExpression<P>,
) => TTreeTransformResult<P>;

/** The group's only child when it has exactly one, else the group. */
export const unwrapGroupIfNeeded = <P extends TFilterProperty>(
  group: TFilterGroupNode<P>,
  preserveNotGroups = true,
): TFilterExpression<P> => {
  if (shouldUnwrapGroup(group, preserveNotGroups)) {
    const [onlyChild] = getGroupChildren(group);
    if (onlyChild) return onlyChild;
  }
  return group;
};

const createGroupTransformResult = <P extends TFilterProperty>(
  groupExpression: TFilterGroupNode<P> | null,
  shouldNotify: boolean,
): TTreeTransformResult<P> => ({
  expression: groupExpression ? unwrapGroupIfNeeded(groupExpression, true) : null,
  shouldNotify,
});

/** Transforms every child; drops children that become `null` and the group if none remain. */
export const transformGroupWithChildren = <P extends TFilterProperty>(
  group: TFilterGroupNode<P>,
  transformFn: TTreeTransformFn<P>,
): TTreeTransformResult<P> => {
  const transformedChildren: TFilterExpression<P>[] = [];
  let shouldNotify = false;

  for (const child of getGroupChildren(group)) {
    const childResult = transformExpressionTree(child, transformFn);
    if (childResult.shouldNotify) shouldNotify = true;
    if (childResult.expression !== null) transformedChildren.push(childResult.expression);
  }

  if (transformedChildren.length === 0) return { expression: null, shouldNotify };
  return createGroupTransformResult({ ...group, children: transformedChildren }, shouldNotify);
};

export const transformGroup = <P extends TFilterProperty>(
  group: TFilterGroupNode<P>,
  transformFn: TTreeTransformFn<P>,
): TTreeTransformResult<P> =>
  processGroupNode(group, {
    onAndGroup: (andGroup) => transformGroupWithChildren(andGroup, transformFn),
  });

/**
 * Applies `transformFn` top-down. When it returns the node unchanged, the children are transformed;
 * when it returns `null` or a different node, that result is used as is. Groups left with one child
 * are unwrapped and empty groups removed. The input tree is not modified.
 */
export const transformExpressionTree = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
  transformFn: TTreeTransformFn<P>,
): TTreeTransformResult<P> => {
  if (!expression) return { expression: null, shouldNotify: false };

  const transformResult = transformFn(expression);
  if (transformResult.expression === null || transformResult.expression !== expression) {
    return transformResult;
  }
  if (isConditionNode(expression)) return { expression, shouldNotify: false };
  if (isGroupNode(expression)) return transformGroup(expression, transformFn);
  throw new Error('Unknown expression type in transformExpressionTree');
};

/** Removes the node with `targetId`; `shouldNotify` is true when that changed the filter's meaning. */
export const removeNodeFromExpression = <P extends TFilterProperty>(
  expression: TFilterExpression<P>,
  targetId: string,
): { expression: TFilterExpression<P> | null; shouldNotify: boolean } => {
  const result = transformExpressionTree(expression, (node) => {
    if (node.id === targetId) {
      const shouldNotify = isConditionNode(node) ? hasValidValue(node.value) : true;
      return { expression: null, shouldNotify };
    }
    return { expression: node, shouldNotify: false };
  });
  return { expression: result.expression, shouldNotify: result.shouldNotify ?? false };
};

/** Drops conditions without a set value, then empty groups, then unwraps single-child groups. */
export const sanitizeAndStabilizeExpression = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
): TFilterExpression<P> | null =>
  transformExpressionTree(expression, (node) => {
    if (isConditionNode(node)) {
      return { expression: hasValidValue(node.value) ? node : null, shouldNotify: false };
    }
    return { expression: node, shouldNotify: false };
  }).expression;
