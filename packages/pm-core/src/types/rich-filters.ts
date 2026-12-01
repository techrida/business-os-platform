/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/types/src/rich-filters/** (adapter.ts,
// builder.ts, config/filter-config.ts, derived/*, expression.ts, field-types/*, operator-configs/*,
// operators/*).
// Modified for Business OS, 2026-12: merged into one module; the React-only fields (`icon`,
// `rightContent`, `tooltipContent`, `iconClassName`, option `icon`) are removed; the empty "extended"
// placeholders are folded into the composed types.

import type { SingleOrArray } from './utils.js';

// -------- OPERATORS --------

export const CORE_LOGICAL_OPERATOR = {
  AND: 'and',
} as const;

export const CORE_EQUALITY_OPERATOR = {
  EXACT: 'exact',
} as const;

export const CORE_COLLECTION_OPERATOR = {
  IN: 'in',
} as const;

export const CORE_COMPARISON_OPERATOR = {
  RANGE: 'range',
} as const;

/** Core operators that take more than one value. */
export const CORE_MULTI_VALUE_OPERATORS = [
  CORE_COLLECTION_OPERATOR.IN,
  CORE_COMPARISON_OPERATOR.RANGE,
] as const;

export const CORE_OPERATORS = {
  ...CORE_EQUALITY_OPERATOR,
  ...CORE_COLLECTION_OPERATOR,
  ...CORE_COMPARISON_OPERATOR,
} as const;

export type TCoreSupportedOperators = (typeof CORE_OPERATORS)[keyof typeof CORE_OPERATORS];

export const LOGICAL_OPERATOR = { ...CORE_LOGICAL_OPERATOR } as const;
export const EQUALITY_OPERATOR = { ...CORE_EQUALITY_OPERATOR } as const;
export const COLLECTION_OPERATOR = { ...CORE_COLLECTION_OPERATOR } as const;
export const COMPARISON_OPERATOR = { ...CORE_COMPARISON_OPERATOR } as const;

export type TLogicalOperator = (typeof LOGICAL_OPERATOR)[keyof typeof LOGICAL_OPERATOR];
export type TEqualityOperator = (typeof EQUALITY_OPERATOR)[keyof typeof EQUALITY_OPERATOR];
export type TCollectionOperator = (typeof COLLECTION_OPERATOR)[keyof typeof COLLECTION_OPERATOR];
export type TComparisonOperator = (typeof COMPARISON_OPERATOR)[keyof typeof COMPARISON_OPERATOR];

/** Every operator a filter condition can use. */
export type TSupportedOperators = TCoreSupportedOperators;

/** Operators shown in the filter UI (no negated operators in the community edition). */
export type TAllAvailableOperatorsForDisplay = TSupportedOperators;

export const MULTI_VALUE_OPERATORS: ReadonlyArray<TSupportedOperators> = [
  ...CORE_MULTI_VALUE_OPERATORS,
];

/** Every supported operator, in display order. */
export const SUPPORTED_OPERATORS: ReadonlyArray<TSupportedOperators> =
  Object.values(CORE_OPERATORS);

// -------- EXPRESSION --------

/**
 * Filter node types.
 * - CONDITION: one filter on one field (for example "state is backlog")
 * - GROUP: a logical container combining filters with AND
 */
export const FILTER_NODE_TYPE = {
  CONDITION: 'condition',
  GROUP: 'group',
} as const;

export type TFilterNodeType = (typeof FILTER_NODE_TYPE)[keyof typeof FILTER_NODE_TYPE];

/** Field that can be filtered (for example `state_id`, `assignee_id`, `created_at`). */
export type TFilterProperty = string;

/** Allowed filter values: primitives plus `null`/`undefined` for empty states. */
export type TFilterValue = string | number | Date | boolean | null | undefined;

type TBaseFilterNode = {
  id: string;
  type: TFilterNodeType;
};

/** Leaf node: one filter condition. */
export type TFilterConditionNode<
  P extends TFilterProperty,
  V extends TFilterValue,
> = TBaseFilterNode & {
  type: typeof FILTER_NODE_TYPE.CONDITION;
  property: P;
  operator: TSupportedOperators;
  value: SingleOrArray<V>;
};

export type TFilterConditionNodeForDisplay<
  P extends TFilterProperty,
  V extends TFilterValue,
> = Omit<TFilterConditionNode<P, V>, 'operator'> & {
  operator: TAllAvailableOperatorsForDisplay;
};

/** Container combining its children with AND. */
export type TFilterAndGroupNode<P extends TFilterProperty> = TBaseFilterNode & {
  type: typeof FILTER_NODE_TYPE.GROUP;
  logicalOperator: typeof LOGICAL_OPERATOR.AND;
  children: TFilterExpression<P>[];
};

export type TFilterGroupNode<P extends TFilterProperty> = TFilterAndGroupNode<P>;

/** Any filter node. */
export type TFilterExpression<P extends TFilterProperty, V extends TFilterValue = TFilterValue> =
  TFilterConditionNode<P, V> | TFilterGroupNode<P>;

export type TFilterConditionPayload<P extends TFilterProperty, V extends TFilterValue> = Omit<
  TFilterConditionNode<P, V>,
  keyof TBaseFilterNode
>;

export type TFilterAndGroupPayload<P extends TFilterProperty> = Omit<
  TFilterAndGroupNode<P>,
  keyof TBaseFilterNode
>;

export type TFilterGroupPayload<P extends TFilterProperty> = TFilterAndGroupPayload<P>;

// -------- ADAPTER AND BUILDER --------

/** External filter format. */
export type TExternalFilter = Record<string, unknown> | undefined | null;

/** Converts between internal filter trees and an external format. */
export interface IFilterAdapter<P extends TFilterProperty, E extends TExternalFilter> {
  toInternal(externalFilter: E): TFilterExpression<P> | null;
  toExternal(internalFilter: TFilterExpression<P> | null): E;
}

export type TFilterConditionForBuild<P extends TFilterProperty, V extends TFilterValue> = {
  property: P;
  operator: TAllAvailableOperatorsForDisplay;
  value: SingleOrArray<V>;
};

export type TBuildFilterExpressionParams<
  P extends TFilterProperty,
  V extends TFilterValue,
  E extends TExternalFilter,
> = {
  conditions: TFilterConditionForBuild<P, V>[];
  adapter: IFilterAdapter<P, E>;
};

// -------- FIELD TYPES --------

export const CORE_FILTER_FIELD_TYPE = {
  DATE: 'date',
  DATE_RANGE: 'date_range',
  SINGLE_SELECT: 'single_select',
  MULTI_SELECT: 'multi_select',
} as const;

export const FILTER_FIELD_TYPE = { ...CORE_FILTER_FIELD_TYPE } as const;

export type TFilterFieldType = (typeof FILTER_FIELD_TYPE)[keyof typeof FILTER_FIELD_TYPE];

export type TNegativeOperatorConfig =
  { allowNegative: true; negOperatorLabel?: string } | { allowNegative?: false };

export type TBaseFilterFieldConfig = {
  isOperatorEnabled?: boolean;
  operatorLabel?: string;
} & TNegativeOperatorConfig;

/** One option of a select filter. */
export interface IFilterOption<V extends TFilterValue> {
  id: string;
  label: string;
  value: V;
  disabled?: boolean;
  description?: string;
}

type TBaseDateFilterFieldConfig = TBaseFilterFieldConfig & {
  /** Earliest allowed date, `YYYY-MM-DD`. */
  min?: string;
  /** Latest allowed date, `YYYY-MM-DD`. */
  max?: string;
};

export type TDateFilterFieldConfig<V extends TFilterValue> = TBaseDateFilterFieldConfig & {
  type: typeof CORE_FILTER_FIELD_TYPE.DATE;
  defaultValue?: V;
};

export type TDateRangeFilterFieldConfig<V extends TFilterValue> = TBaseDateFilterFieldConfig & {
  type: typeof CORE_FILTER_FIELD_TYPE.DATE_RANGE;
  defaultValue?: V[];
};

type TFilterOptionsSource<V extends TFilterValue> =
  IFilterOption<V>[] | (() => IFilterOption<V>[] | Promise<IFilterOption<V>[]>);

export type TSingleSelectFilterFieldConfig<V extends TFilterValue> = TBaseFilterFieldConfig & {
  type: typeof CORE_FILTER_FIELD_TYPE.SINGLE_SELECT;
  defaultValue?: V;
  getOptions: TFilterOptionsSource<V>;
};

export type TMultiSelectFilterFieldConfig<V extends TFilterValue> = TBaseFilterFieldConfig & {
  type: typeof CORE_FILTER_FIELD_TYPE.MULTI_SELECT;
  defaultValue?: V[];
  getOptions: TFilterOptionsSource<V>;
  singleValueOperator: TSupportedOperators;
};

export type TCoreFilterFieldConfigs<V extends TFilterValue = TFilterValue> =
  | TDateFilterFieldConfig<V>
  | TDateRangeFilterFieldConfig<V>
  | TSingleSelectFilterFieldConfig<V>
  | TMultiSelectFilterFieldConfig<V>;

export type TSupportedFilterFieldConfigs<V extends TFilterValue = TFilterValue> =
  TCoreFilterFieldConfigs<V>;

// -------- OPERATOR CONFIGS --------

export type TCoreExactOperatorConfigs =
  TSingleSelectFilterFieldConfig<TFilterValue> | TDateFilterFieldConfig<TFilterValue>;

export type TCoreInOperatorConfigs = TMultiSelectFilterFieldConfig<TFilterValue>;

export type TCoreRangeOperatorConfigs = TDateRangeFilterFieldConfig<TFilterValue>;

export type TCoreOperatorSpecificConfigs = {
  [CORE_EQUALITY_OPERATOR.EXACT]: TCoreExactOperatorConfigs;
  [CORE_COLLECTION_OPERATOR.IN]: TCoreInOperatorConfigs;
  [CORE_COMPARISON_OPERATOR.RANGE]: TCoreRangeOperatorConfigs;
};

export type TExactOperatorConfigs = TCoreExactOperatorConfigs;
export type TInOperatorConfigs = TCoreInOperatorConfigs;
export type TRangeOperatorConfigs = TCoreRangeOperatorConfigs;

/** Each operator mapped to the field configurations it supports. */
export type TOperatorSpecificConfigs = TCoreOperatorSpecificConfigs;

export type TOperatorConfigMap = Map<
  keyof TOperatorSpecificConfigs,
  TOperatorSpecificConfigs[keyof TOperatorSpecificConfigs]
>;

/** Configuration of one filterable property. */
export type TFilterConfig<P extends TFilterProperty> = {
  id: P;
  label: string;
  isEnabled: boolean;
  allowMultipleFilters?: boolean;
  supportedOperatorConfigsMap: TOperatorConfigMap;
};

// -------- DERIVED OPERATOR SETS --------

/** The operator key `K` when its configuration overlaps `TTargetFilter`, else `never`. */
export type TFilterOperatorHelper<
  TOperatorConfigs,
  K extends keyof TOperatorConfigs,
  TTargetFilter,
> = TTargetFilter extends TOperatorConfigs[K]
  ? K
  : TOperatorConfigs[K] extends TTargetFilter
    ? K
    : never;

export type TCoreSupportedSingleDateFilterOperators<V extends TFilterValue = TFilterValue> = {
  [K in keyof TCoreOperatorSpecificConfigs]: TFilterOperatorHelper<
    TCoreOperatorSpecificConfigs,
    K,
    TDateFilterFieldConfig<V>
  >;
}[keyof TCoreOperatorSpecificConfigs];

export type TCoreSupportedRangeDateFilterOperators<V extends TFilterValue = TFilterValue> = {
  [K in keyof TCoreOperatorSpecificConfigs]: TFilterOperatorHelper<
    TCoreOperatorSpecificConfigs,
    K,
    TDateRangeFilterFieldConfig<V>
  >;
}[keyof TCoreOperatorSpecificConfigs];

export type TCoreSupportedDateFilterOperators<V extends TFilterValue = TFilterValue> =
  TCoreSupportedSingleDateFilterOperators<V> | TCoreSupportedRangeDateFilterOperators<V>;

export type TCoreSupportedSingleSelectFilterOperators<V extends TFilterValue = TFilterValue> = {
  [K in keyof TCoreOperatorSpecificConfigs]: TFilterOperatorHelper<
    TCoreOperatorSpecificConfigs,
    K,
    TSingleSelectFilterFieldConfig<V>
  >;
}[keyof TCoreOperatorSpecificConfigs];

export type TCoreSupportedMultiSelectFilterOperators<V extends TFilterValue = TFilterValue> = {
  [K in keyof TCoreOperatorSpecificConfigs]: TFilterOperatorHelper<
    TCoreOperatorSpecificConfigs,
    K,
    TMultiSelectFilterFieldConfig<V>
  >;
}[keyof TCoreOperatorSpecificConfigs];

export type TCoreSupportedSelectFilterOperators<V extends TFilterValue = TFilterValue> =
  TCoreSupportedSingleSelectFilterOperators<V> | TCoreSupportedMultiSelectFilterOperators<V>;

export type TSupportedDateFilterOperators<V extends TFilterValue = TFilterValue> =
  TCoreSupportedDateFilterOperators<V>;

export type TAllAvailableDateFilterOperatorsForDisplay<V extends TFilterValue = TFilterValue> =
  TSupportedDateFilterOperators<V>;

export type TSupportedSelectFilterOperators<V extends TFilterValue = TFilterValue> =
  TCoreSupportedSelectFilterOperators<V>;

export type TAllAvailableSelectFilterOperatorsForDisplay<V extends TFilterValue = TFilterValue> =
  TSupportedSelectFilterOperators<V>;
