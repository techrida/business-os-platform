/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/utils/src/rich-filters/factories/nodes/core.ts.
// Modified for Business OS, 2026-12: node ids come from an injectable generator (default
// `crypto.randomUUID`, with a counter fallback where it is unavailable) instead of the `uuid` package;
// `createConditionNode` rejects malformed values (see `assertConditionValueShape`) and copies only the
// payload fields, so passing an existing node still gives a new id.

import { FILTER_NODE_TYPE, LOGICAL_OPERATOR } from '../types/rich-filters.js';
import type {
  TFilterAndGroupNode,
  TFilterConditionNode,
  TFilterConditionPayload,
  TFilterExpression,
  TFilterProperty,
  TFilterValue,
} from '../types/rich-filters.js';
import { assertConditionValueShape } from './validators.js';

/** Returns a new unique node id. */
export type TNodeIdGenerator = () => string;

let fallbackCounter = 0;

/** `crypto.randomUUID` when the runtime has it (Node, secure browser contexts), else a counter id. */
export const defaultNodeIdGenerator: TNodeIdGenerator = () => {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  fallbackCounter += 1;
  return `node-${fallbackCounter.toString(36)}-${Math.random().toString(36).slice(2)}`;
};

export interface TNodeFactoryOptions {
  generateId?: TNodeIdGenerator;
}

/**
 * A condition node with a new id. The value may be empty (`null`, `undefined` or `[]`) while the user
 * is still choosing it; any other value must match the operator's shape, so a `range` value holding
 * `null` or `undefined` throws `FilterValidationError`.
 */
export const createConditionNode = <P extends TFilterProperty, V extends TFilterValue>(
  condition: TFilterConditionPayload<P, V>,
  options: TNodeFactoryOptions = {},
): TFilterConditionNode<P, V> => {
  assertConditionValueShape(condition.operator, condition.value);
  // Only the payload fields are copied: spreading the argument would let the `id` (or `type`) of an
  // existing node passed in here replace the new one.
  return {
    id: (options.generateId ?? defaultNodeIdGenerator)(),
    type: FILTER_NODE_TYPE.CONDITION,
    property: condition.property,
    operator: condition.operator,
    value: condition.value,
  };
};

/** An AND group with a new id. */
export const createAndGroupNode = <P extends TFilterProperty>(
  nodes: TFilterExpression<P>[],
  options: TNodeFactoryOptions = {},
): TFilterAndGroupNode<P> => ({
  id: (options.generateId ?? defaultNodeIdGenerator)(),
  type: FILTER_NODE_TYPE.GROUP,
  logicalOperator: LOGICAL_OPERATOR.AND,
  children: nodes,
});
