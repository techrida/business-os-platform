// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import type {
  TAllAvailableDateFilterOperatorsForDisplay,
  TAllAvailableOperatorsForDisplay,
  TFilterConditionForBuild,
  TFilterExpression,
  TFilterValue,
} from '../types/rich-filters.js';
import type { SingleOrArray } from '../types/utils.js';
import { buildExternalFilter, buildFilterExpression } from './builder.js';
import { workItemFiltersAdapter } from './codec.js';
import { createExpressionComparable, deepCompareFilterExpressions } from './comparison.js';
import {
  getGroupChildren,
  isAndGroupNode,
  isConditionNode,
  isDateFilterType,
  isGroupNode,
} from './guards.js';
import {
  addAndCondition,
  replaceNodeInExpression,
  updateNodeInExpression,
} from './manipulation.js';
import { createAndGroupNode, createConditionNode, defaultNodeIdGenerator } from './nodes.js';
import {
  getDateOperatorLabel,
  getDateOperatorLabelI18nKey,
  getOperatorForPayload,
  getOperatorLabel,
  getOperatorLabelI18nKey,
  isDateFilterOperator,
  isMultiValueOperator,
} from './operators.js';
import {
  removeNodeFromExpression,
  sanitizeAndStabilizeExpression,
  unwrapGroupIfNeeded,
} from './transformation.js';
import {
  TreeTraversalMode,
  extractConditions,
  extractConditionsWithDisplayOperators,
  findConditionsByPropertyAndOperator,
  findImmediateParent,
  findNodeById,
  findParentChain,
  traverseExpressionTree,
} from './traversal.js';
import { FilterValidationError } from './validators.js';
import { getFilterValueLength, toFilterArray } from './values.js';

// Deliberately malformed input that the types would otherwise reject.
const loose = (value: unknown): SingleOrArray<TFilterValue> => value as SingleOrArray<TFilterValue>;

const ids = (): (() => string) => {
  let n = 0;
  return () => `n${(n += 1)}`;
};

/** root(and) -> [a, inner(and) -> [b, c]] */
const tree = (): TFilterExpression<string> => {
  const generateId = ids();
  const a = createConditionNode(
    { property: 'state_id', operator: 'in', value: ['s1'] },
    { generateId },
  );
  const b = createConditionNode(
    { property: 'priority', operator: 'exact', value: 'high' },
    { generateId },
  );
  const c = createConditionNode(
    { property: 'label_id', operator: 'in', value: [] },
    { generateId },
  );
  const inner = createAndGroupNode([b, c], { generateId });
  return createAndGroupNode([a, inner], { generateId });
};

describe('nodes and guards', () => {
  it('creates nodes with generated ids', () => {
    const node = createConditionNode({ property: 'p', operator: 'exact', value: 'v' });
    expect(node.id).toMatch(/[0-9a-f-]{36}/);
    expect(defaultNodeIdGenerator()).not.toBe(defaultNodeIdGenerator());
    expect(isConditionNode(node)).toBe(true);
    const group = createAndGroupNode([node]);
    expect(isGroupNode(group) && isAndGroupNode(group)).toBe(true);
    expect(getGroupChildren(group)).toEqual([node]);
    expect(isDateFilterType('date_range')).toBe(true);
    expect(isDateFilterType('multi_select')).toBe(false);
  });

  it('rejects malformed values at creation', () => {
    expect(() => createConditionNode({ property: 'p', operator: 'exact', value: ['a'] })).toThrow(
      FilterValidationError,
    );
    expect(() =>
      createConditionNode({ property: 'p', operator: 'bogus' as 'exact', value: 'a' }),
    ).toThrow(FilterValidationError);
  });
});

describe('traversal', () => {
  it('walks depth-first in each mode', () => {
    const expression = tree();
    expect(traverseExpressionTree(expression, (n) => n.id)).toEqual(['n5', 'n1', 'n4', 'n2', 'n3']);
    expect(traverseExpressionTree(expression, (n) => n.id, TreeTraversalMode.GROUPS)).toEqual([
      'n5',
      'n4',
    ]);
    expect(
      traverseExpressionTree(expression, (_n, _p, depth) => depth, TreeTraversalMode.CONDITIONS),
    ).toEqual([1, 2, 2]);
  });

  it('finds nodes and parents', () => {
    const expression = tree();
    expect(findNodeById(expression, 'n2')?.id).toBe('n2');
    expect(findNodeById(expression, 'zz')).toBeNull();
    expect(findParentChain(expression, 'n3')?.map((g) => g.id)).toEqual(['n4', 'n5']);
    expect(findImmediateParent(expression, 'n1')?.id).toBe('n5');
    expect(findImmediateParent(expression, 'zz')).toBeNull();
  });

  it('extracts conditions', () => {
    const expression = tree();
    expect(extractConditions(expression).map((c) => c.property)).toEqual([
      'state_id',
      'priority',
      'label_id',
    ]);
    expect(extractConditionsWithDisplayOperators(expression).map((c) => c.operator)).toEqual([
      'in',
      'exact',
      'in',
    ]);
    expect(findConditionsByPropertyAndOperator(expression, 'priority', 'exact')).toHaveLength(1);
  });
});

describe('transformation', () => {
  it('sanitizes empty conditions and unwraps single-child groups', () => {
    const result = sanitizeAndStabilizeExpression(tree());
    expect(result && isGroupNode(result) ? result.children.map((c) => c.id) : []).toEqual([
      'n1',
      'n2',
    ]);
    expect(sanitizeAndStabilizeExpression(null)).toBeNull();
  });

  it('removes nodes and reports meaningful changes', () => {
    const expression = tree();
    const removedEmpty = removeNodeFromExpression(expression, 'n3');
    expect(removedEmpty.shouldNotify).toBe(false);
    const removedSet = removeNodeFromExpression(expression, 'n1');
    expect(removedSet.shouldNotify).toBe(true);
    expect(removedSet.expression?.id).toBe('n4');
    expect(removeNodeFromExpression(expression, 'n5').expression).toBeNull();
  });

  it('unwraps only single-child groups', () => {
    const generateId = ids();
    const only = createConditionNode(
      { property: 'p', operator: 'exact', value: 'v' },
      { generateId },
    );
    expect(unwrapGroupIfNeeded(createAndGroupNode([only], { generateId }))).toBe(only);
  });

  it('does not mutate its input', () => {
    const expression = tree();
    const snapshot = structuredClone(expression);
    sanitizeAndStabilizeExpression(expression);
    removeNodeFromExpression(expression, 'n2');
    expect(expression).toEqual(snapshot);
  });
});

describe('manipulation', () => {
  it('adds AND conditions without mutating', () => {
    const generateId = ids();
    const a = createConditionNode({ property: 'p', operator: 'exact', value: 'a' }, { generateId });
    const b = createConditionNode({ property: 'q', operator: 'exact', value: 'b' }, { generateId });
    expect(addAndCondition(null, a)).toBe(a);
    const group = addAndCondition(a, b, { generateId });
    expect(isGroupNode(group) ? group.children : []).toEqual([a, b]);
    const original = structuredClone(group);
    const c = createConditionNode({ property: 'r', operator: 'exact', value: 'c' }, { generateId });
    const extended = addAndCondition(group, c);
    expect(group).toEqual(original);
    expect(isGroupNode(extended) ? extended.children.length : 0).toBe(3);
  });

  it('replaces and updates nodes immutably', () => {
    const expression = tree();
    const snapshot = structuredClone(expression);
    const replacement = createConditionNode(
      { property: 'x', operator: 'exact', value: 'y' },
      { generateId: () => 'r' },
    );
    expect(findNodeById(replaceNodeInExpression(expression, 'n2', replacement), 'r')).toBe(
      replacement,
    );
    expect(replaceNodeInExpression(expression, 'zz', replacement)).toEqual(expression);

    const updated = updateNodeInExpression(expression, 'n2', { value: 'low' });
    const node = findNodeById(updated, 'n2');
    expect(node && isConditionNode(node) ? node.value : undefined).toBe('low');
    expect(expression).toEqual(snapshot);
    expect(updateNodeInExpression(expression, 'n4', { value: 'x' })).toBe(expression);
  });

  it('refuses an update that would give a range a null bound', () => {
    const range = createConditionNode({
      property: 'start_date',
      operator: 'range',
      value: ['2024-01-01', '2024-02-01'],
    });
    expect(() =>
      updateNodeInExpression(range, range.id, { value: loose(['2024-01-01', null]) }),
    ).toThrow(FilterValidationError);
  });
});

describe('comparison', () => {
  it('ignores ids, child order and empty conditions', () => {
    const generateId = ids();
    const a = () =>
      createConditionNode({ property: 'p', operator: 'in', value: ['1', '2'] }, { generateId });
    const b = () =>
      createConditionNode({ property: 'q', operator: 'exact', value: 'x' }, { generateId });
    const empty = createConditionNode({ property: 'r', operator: 'in', value: [] }, { generateId });
    expect(
      deepCompareFilterExpressions(
        createAndGroupNode([a(), b()], { generateId }),
        createAndGroupNode([b(), empty, a()], { generateId }),
      ),
    ).toBe(true);
    expect(deepCompareFilterExpressions(null, createAndGroupNode([empty]))).toBe(true);
    expect(deepCompareFilterExpressions(a(), b())).toBe(false);
    expect(deepCompareFilterExpressions(a(), null)).toBe(false);
  });

  it('keeps value order significant, as Plane does', () => {
    const x = createConditionNode({ property: 'p', operator: 'in', value: ['1', '2'] });
    const y = createConditionNode({ property: 'p', operator: 'in', value: ['2', '1'] });
    expect(deepCompareFilterExpressions(x, y)).toBe(false);
    expect(createExpressionComparable(x)).toEqual({
      type: 'condition',
      property: 'p',
      operator: 'in',
      value: ['1', '2'],
    });
  });
});

describe('builder', () => {
  it('builds none, one, or an AND group', () => {
    expect(buildFilterExpression([])).toBeNull();
    const one = buildFilterExpression([{ property: 'priority', operator: 'exact', value: 'low' }]);
    expect(one && isConditionNode(one)).toBe(true);
    const two = buildFilterExpression([
      { property: 'priority', operator: 'exact', value: 'low' },
      { property: 'state_id', operator: 'in', value: ['a,b'] },
    ]);
    expect(two && isGroupNode(two) ? two.children.length : 0).toBe(2);
  });

  it('validates against a schema and rejects drafts', () => {
    expect(() =>
      buildFilterExpression<string, TFilterValue>(
        [{ property: 'nope', operator: 'exact', value: 'x' }],
        {
          schema: { priority: { operators: ['exact'], valueKind: 'string' } },
        },
      ),
    ).toThrow(FilterValidationError);
    expect(() => buildFilterExpression([{ property: 'p', operator: 'in', value: [] }])).toThrow(
      FilterValidationError,
    );
    expect(() =>
      buildFilterExpression([
        { property: 'd', operator: 'range', value: ['2024-02-01', '2024-01-01'] },
      ]),
    ).toThrow(FilterValidationError);
  });

  it('builds the external form through an adapter', () => {
    expect(
      buildExternalFilter({
        conditions: [{ property: 'state_id', operator: 'in', value: ['a,b', 'c'] }],
        adapter: workItemFiltersAdapter,
      }),
    ).toEqual({ state_id__in: 'a\\,b,c' });
  });

  it('rejects a sparse condition list instead of dropping its conditions', () => {
    const conditions: TFilterConditionForBuild<string, TFilterValue>[] = [];
    conditions[1] = { property: 'priority', operator: 'exact', value: 'high' };
    expect(() => buildFilterExpression(conditions)).toThrow(FilterValidationError);
    try {
      buildFilterExpression(conditions);
    } catch (error) {
      expect(error instanceof FilterValidationError ? error.issues : []).toEqual([
        {
          path: 'conditions[0]',
          code: 'invalid-node',
          message: 'Condition is missing (array hole)',
        },
      ]);
    }
    expect(() => buildExternalFilter({ conditions, adapter: workItemFiltersAdapter })).toThrow(
      FilterValidationError,
    );
  });
});

describe('operators and values', () => {
  it('labels operators', () => {
    expect(getOperatorLabel('in')).toBe('is any of');
    expect(getOperatorLabel(undefined)).toBe('--');
    expect(getOperatorLabel('toString' as 'in')).toBe('--');
    expect(getDateOperatorLabel('range')).toBe('between');
    expect(getOperatorLabelI18nKey('exact')).toBe('rich_filters.operators.is');
    expect(isDateFilterOperator('range')).toBe(true);
    expect(isDateFilterOperator('in')).toBe(false);
    expect(isMultiValueOperator('in')).toBe(true);
    expect(isMultiValueOperator('exact')).toBe(false);
    expect(getOperatorForPayload('exact')).toEqual({ operator: 'exact', isNegation: false });
  });

  it('normalizes values to arrays', () => {
    expect(toFilterArray(null)).toEqual([]);
    expect(toFilterArray('a')).toEqual(['a']);
    expect(toFilterArray(loose(['a', null, 'b']))).toEqual(['a', 'b']);
    expect(getFilterValueLength(undefined)).toBe(0);
    expect(getFilterValueLength('a')).toBe(1);
    expect(getFilterValueLength(['a', 'b'])).toBe(2);
  });
});

describe('review regressions', () => {
  it('createConditionNode gives an existing node a new id', () => {
    const existing = createConditionNode(
      { property: 'priority', operator: 'exact', value: 'high' },
      { generateId: () => 'old' },
    );
    const copy = createConditionNode(existing, { generateId: () => 'new' });
    expect(copy).toEqual({
      id: 'new',
      type: 'condition',
      property: 'priority',
      operator: 'exact',
      value: 'high',
    });
  });

  it('replaceNodeInExpression returns the input when no node has the id', () => {
    const child = createConditionNode(
      { property: 'priority', operator: 'exact', value: 'high' },
      { generateId: () => 'child' },
    );
    const group = createAndGroupNode([child], { generateId: () => 'group' });
    const replacement = createConditionNode(
      { property: 'priority', operator: 'exact', value: 'low' },
      { generateId: () => 'replacement' },
    );
    expect(replaceNodeInExpression(group, 'missing', replacement)).toBe(group);
    expect(replaceNodeInExpression(group, 'child', replacement).id).toBe('replacement');
  });

  it('i18n-key lookups ignore inherited property names', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(
        getOperatorLabelI18nKey(name as TAllAvailableOperatorsForDisplay),
        name,
      ).toBeUndefined();
      expect(
        getDateOperatorLabelI18nKey(name as TAllAvailableDateFilterOperatorsForDisplay),
        name,
      ).toBeUndefined();
    }
    expect(getOperatorLabelI18nKey('in')).toBe('rich_filters.operators.is_any_of');
    expect(getDateOperatorLabelI18nKey('exact')).toBe('rich_filters.operators.is');
  });
});
