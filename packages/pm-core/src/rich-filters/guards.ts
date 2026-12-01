/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/utils/src/rich-filters/types/{core,shared}.ts.
// Modified for Business OS, 2026-12: unchanged apart from imports and formatting.

import { FILTER_FIELD_TYPE, FILTER_NODE_TYPE, LOGICAL_OPERATOR } from '../types/rich-filters.js';
import type {
  TFilterAndGroupNode,
  TFilterConditionNode,
  TFilterExpression,
  TFilterFieldType,
  TFilterGroupNode,
  TFilterProperty,
  TFilterValue,
} from '../types/rich-filters.js';

export const isConditionNode = <P extends TFilterProperty, V extends TFilterValue = TFilterValue>(
  node: TFilterExpression<P>,
): node is TFilterConditionNode<P, V> => node.type === FILTER_NODE_TYPE.CONDITION;

export const isGroupNode = <P extends TFilterProperty>(
  node: TFilterExpression<P>,
): node is TFilterGroupNode<P> => node.type === FILTER_NODE_TYPE.GROUP;

export const isAndGroupNode = <P extends TFilterProperty>(
  group: TFilterGroupNode<P>,
): group is TFilterAndGroupNode<P> => group.logicalOperator === LOGICAL_OPERATOR.AND;

export const hasChildrenProperty = <P extends TFilterProperty>(
  group: TFilterGroupNode<P>,
): group is TFilterAndGroupNode<P> => {
  const groupWithChildren = group as { children?: unknown };
  return 'children' in group && Array.isArray(groupWithChildren.children);
};

export const getAndGroupChildren = <P extends TFilterProperty>(
  group: TFilterAndGroupNode<P>,
): TFilterExpression<P>[] => group.children;

export const isDateFilterType = (
  type: TFilterFieldType,
): type is typeof FILTER_FIELD_TYPE.DATE | typeof FILTER_FIELD_TYPE.DATE_RANGE =>
  type === FILTER_FIELD_TYPE.DATE || type === FILTER_FIELD_TYPE.DATE_RANGE;

type TProcessGroupNodeHandlers<P extends TFilterProperty, T> = {
  onAndGroup: (group: TFilterAndGroupNode<P>) => T;
};

/** Runs the handler for the group's logical operator. */
export const processGroupNode = <P extends TFilterProperty, T>(
  group: TFilterGroupNode<P>,
  handlers: TProcessGroupNodeHandlers<P, T>,
): T => {
  if (isAndGroupNode(group)) return handlers.onAndGroup(group);
  throw new Error(
    `Invalid group node: unknown logical operator ${String((group as { logicalOperator?: unknown }).logicalOperator)}`,
  );
};

export const getGroupChildren = <P extends TFilterProperty>(
  group: TFilterGroupNode<P>,
): TFilterExpression<P>[] =>
  processGroupNode(group, { onAndGroup: (andGroup) => getAndGroupChildren(andGroup) });
