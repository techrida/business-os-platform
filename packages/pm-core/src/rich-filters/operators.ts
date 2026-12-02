/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/utils/src/rich-filters/operators/{core,shared}.ts.
// Modified for Business OS, 2026-12: lodash `get` and the plain index into the i18n-key maps are
// replaced by an own-property lookup, so `constructor` and other inherited names find nothing; adds
// `isMultiValueOperator`.

import {
  DATE_OPERATOR_LABEL_I18N_KEYS_MAP,
  DATE_OPERATOR_LABELS_MAP,
  EMPTY_OPERATOR_LABEL,
  OPERATOR_LABEL_I18N_KEYS_MAP,
  OPERATOR_LABELS_MAP,
} from '../constants/rich-filters.js';
import { MULTI_VALUE_OPERATORS } from '../types/rich-filters.js';
import type {
  TAllAvailableDateFilterOperatorsForDisplay,
  TAllAvailableOperatorsForDisplay,
  TFilterValue,
  TSupportedOperators,
} from '../types/rich-filters.js';

const lookup = (map: Readonly<Partial<Record<string, string>>>, key: string): string | undefined =>
  Object.hasOwn(map, key) ? map[key] : undefined;

export const getOperatorLabel = (operator: TAllAvailableOperatorsForDisplay | undefined): string =>
  operator ? (lookup(OPERATOR_LABELS_MAP, operator) ?? EMPTY_OPERATOR_LABEL) : EMPTY_OPERATOR_LABEL;

export const getDateOperatorLabel = (
  operator: TAllAvailableDateFilterOperatorsForDisplay | undefined,
): string =>
  operator
    ? (lookup(DATE_OPERATOR_LABELS_MAP, operator) ?? EMPTY_OPERATOR_LABEL)
    : EMPTY_OPERATOR_LABEL;

export const getOperatorLabelI18nKey = (
  operator: TAllAvailableOperatorsForDisplay | undefined,
): string | undefined => (operator ? lookup(OPERATOR_LABEL_I18N_KEYS_MAP, operator) : undefined);

export const getDateOperatorLabelI18nKey = (
  operator: TAllAvailableDateFilterOperatorsForDisplay | undefined,
): string | undefined =>
  operator ? lookup(DATE_OPERATOR_LABEL_I18N_KEYS_MAP, operator) : undefined;

export const isDateFilterOperator = <V extends TFilterValue = TFilterValue>(
  operator: TAllAvailableOperatorsForDisplay,
): operator is TAllAvailableDateFilterOperatorsForDisplay<V> =>
  Object.hasOwn(DATE_OPERATOR_LABELS_MAP, operator);

/** Whether the operator takes an array of values (`in`, `range`). */
export const isMultiValueOperator = (operator: TSupportedOperators): boolean =>
  MULTI_VALUE_OPERATORS.includes(operator);

export type TOperatorForPayload = {
  operator: TSupportedOperators;
  isNegation: boolean;
};

/** The stored operator for a display operator (the community edition has no negated operators). */
export const getOperatorForPayload = (
  displayOperator: TAllAvailableOperatorsForDisplay,
): TOperatorForPayload => ({ operator: displayOperator, isNegation: false });
