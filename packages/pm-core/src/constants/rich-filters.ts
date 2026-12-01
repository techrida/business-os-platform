/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/constants/src/rich-filters/**
// (operator-labels/{core,extended,index}.ts, option.ts).
// Modified for Business OS, 2026-12: merged into one module; the empty extended and negated label maps
// are folded in; adds `OPERATOR_OPTIONS`, the operator list for a filter UI.

import {
  CORE_COLLECTION_OPERATOR,
  CORE_COMPARISON_OPERATOR,
  CORE_EQUALITY_OPERATOR,
  SUPPORTED_OPERATORS,
} from '../types/rich-filters.js';
import type {
  TAllAvailableDateFilterOperatorsForDisplay,
  TAllAvailableOperatorsForDisplay,
  TCoreSupportedDateFilterOperators,
  TCoreSupportedOperators,
  TExternalFilter,
} from '../types/rich-filters.js';

// -------- OPERATOR LABELS --------

export const CORE_OPERATOR_LABELS_MAP: Readonly<Record<TCoreSupportedOperators, string>> = {
  [CORE_EQUALITY_OPERATOR.EXACT]: 'is',
  [CORE_COLLECTION_OPERATOR.IN]: 'is any of',
  [CORE_COMPARISON_OPERATOR.RANGE]: 'between',
};

export const CORE_DATE_OPERATOR_LABELS_MAP: Readonly<
  Record<TCoreSupportedDateFilterOperators, string>
> = {
  [CORE_EQUALITY_OPERATOR.EXACT]: 'is',
  [CORE_COMPARISON_OPERATOR.RANGE]: 'between',
};

export const CORE_OPERATOR_LABEL_I18N_KEYS_MAP: Readonly<Record<TCoreSupportedOperators, string>> =
  {
    [CORE_EQUALITY_OPERATOR.EXACT]: 'rich_filters.operators.is',
    [CORE_COLLECTION_OPERATOR.IN]: 'rich_filters.operators.is_any_of',
    [CORE_COMPARISON_OPERATOR.RANGE]: 'rich_filters.operators.between',
  };

export const CORE_DATE_OPERATOR_LABEL_I18N_KEYS_MAP: Readonly<
  Record<TCoreSupportedDateFilterOperators, string>
> = {
  [CORE_EQUALITY_OPERATOR.EXACT]: 'rich_filters.operators.is',
  [CORE_COMPARISON_OPERATOR.RANGE]: 'rich_filters.operators.between',
};

/** Label for an unselected operator. */
export const EMPTY_OPERATOR_LABEL = '--';

export const OPERATOR_LABELS_MAP: Readonly<Record<TAllAvailableOperatorsForDisplay, string>> = {
  ...CORE_OPERATOR_LABELS_MAP,
};

export const DATE_OPERATOR_LABELS_MAP: Readonly<
  Record<TAllAvailableDateFilterOperatorsForDisplay, string>
> = {
  ...CORE_DATE_OPERATOR_LABELS_MAP,
};

/** Translation keys; operators without one fall back to their English label. */
export const OPERATOR_LABEL_I18N_KEYS_MAP: Readonly<
  Partial<Record<TAllAvailableOperatorsForDisplay, string>>
> = {
  ...CORE_OPERATOR_LABEL_I18N_KEYS_MAP,
};

export const DATE_OPERATOR_LABEL_I18N_KEYS_MAP: Readonly<
  Partial<Record<TAllAvailableDateFilterOperatorsForDisplay, string>>
> = {
  ...CORE_DATE_OPERATOR_LABEL_I18N_KEYS_MAP,
};

/** Operators with their English labels and translation keys, in display order. */
export const OPERATOR_OPTIONS: readonly {
  value: TAllAvailableOperatorsForDisplay;
  label: string;
  i18nKey: string | undefined;
}[] = SUPPORTED_OPERATORS.map((value) => ({
  value,
  label: OPERATOR_LABELS_MAP[value],
  i18nKey: OPERATOR_LABEL_I18N_KEYS_MAP[value],
}));

// -------- FILTER OPTIONS --------

export type TConfigOptions = Record<string, unknown>;

export const DEFAULT_FILTER_CONFIG_OPTIONS: TConfigOptions = {};

export type TClearFilterOptions = {
  label?: string;
  onFilterClear: () => void | Promise<void>;
  isDisabled?: boolean;
};

export type TSaveViewOptions<E extends TExternalFilter> = {
  label?: string;
  onViewSave: (expression: E) => void | Promise<void>;
  isDisabled?: boolean;
};

export type TUpdateViewOptions<E extends TExternalFilter> = {
  label?: string;
  hasAdditionalChanges?: boolean;
  onViewUpdate: (expression: E) => void | Promise<void>;
  isDisabled?: boolean;
};

export type TExpressionOptions<E extends TExternalFilter> = {
  clearFilterOptions?: TClearFilterOptions;
  saveViewOptions?: TSaveViewOptions<E>;
  updateViewOptions?: TUpdateViewOptions<E>;
};

export const DEFAULT_FILTER_EXPRESSION_OPTIONS: TExpressionOptions<TExternalFilter> = {};

export type TAutoVisibilityOptions =
  { autoSetVisibility: true } | { autoSetVisibility: false; isVisibleOnMount: boolean };

export const DEFAULT_FILTER_VISIBILITY_OPTIONS: TAutoVisibilityOptions = {
  autoSetVisibility: true,
};

export type TFilterOptions<E extends TExternalFilter> = {
  expression: Partial<TExpressionOptions<E>>;
  config: Partial<TConfigOptions>;
  visibility: TAutoVisibilityOptions;
};
