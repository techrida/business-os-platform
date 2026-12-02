/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/utils/src/rich-filters/validators/{core,shared}.ts.
// Modified for Business OS, 2026-12: adds strict validation of whole expressions from untrusted input
// (node shape, ids, property keys against a schema, operator support, value shape per operator, and
// `range` bounds: no `null`/`undefined`, parseable, same kind, not inverted) plus the work-item schema.
// Array holes are rejected in values and group children; duplicate `in` values are found by their
// encoded form (exact decimal value for `number` properties); numeric bounds are compared as exact
// decimals and timestamps to any fractional-second precision, so precision loss cannot hide an
// inverted range. A numeric string whose decimal point position is not a safe integer is malformed.
// `allowedValues` applies to every value kind and to both `range` bounds, compared by the kind's canonical value (exact decimal
// for `number`). `toExactNumber` converts only when the double's exact value and its printed form
// both equal the input, and integers only within the safe-integer range.

import { STATE_GROUP_KEYS } from '../constants/state.js';
import { compareTimestamps, parseTimestamp } from '../gantt/calendar-date.js';
import type { ParsedTimestamp } from '../gantt/calendar-date.js';
import {
  COLLECTION_OPERATOR,
  COMPARISON_OPERATOR,
  EQUALITY_OPERATOR,
  FILTER_NODE_TYPE,
  LOGICAL_OPERATOR,
  SUPPORTED_OPERATORS,
} from '../types/rich-filters.js';
import type {
  TFilterExpression,
  TFilterGroupNode,
  TFilterProperty,
  TFilterValue,
  TSupportedOperators,
} from '../types/rich-filters.js';
import type { SingleOrArray } from '../types/utils.js';
import type { TWorkItemFilterProperty } from '../types/view-props.js';
import { trimLeadingZeros, trimTrailingZeros } from '../utils/digits.js';
import { getGroupChildren, isConditionNode, isGroupNode } from './guards.js';

// -------- PLANE HELPERS --------

/** Whether a value counts as set: not `null`/`undefined`, and an array with at least one set item. */
export const hasValidValue = (value: SingleOrArray<TFilterValue>): boolean => {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) {
    if (value.length === 0) return false;
    return value.some((v) => v !== null && v !== undefined);
  }
  return true;
};

/** Whether an expression holds at least one condition with a set value. */
export const shouldNotifyChangeForExpression = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
): boolean => {
  if (!expression) return false;
  if (isConditionNode(expression)) return hasValidValue(expression.value);
  if (isGroupNode(expression)) {
    return getGroupChildren(expression).some((child) => shouldNotifyChangeForExpression(child));
  }
  return false;
};

/** A group with exactly one child can be replaced by that child. */
export const shouldUnwrapGroup = <P extends TFilterProperty>(
  group: TFilterGroupNode<P>,
  _preserveNotGroups = true,
): boolean => getGroupChildren(group).length === 1;

// -------- SCHEMA --------

/** Kind of value a property holds. `date` values are `YYYY-MM-DD` or timestamp strings. */
export type TFilterValueKind = 'string' | 'number' | 'date' | 'boolean';

export interface TFilterPropertySchema {
  readonly operators: readonly TSupportedOperators[];
  readonly valueKind: TFilterValueKind;
  /** When set, every value must be one of these. */
  readonly allowedValues?: readonly string[];
}

export type TFilterSchema<P extends string = string> = Readonly<Record<P, TFilterPropertySchema>>;

const ID_PROPERTY: TFilterPropertySchema = {
  operators: [EQUALITY_OPERATOR.EXACT, COLLECTION_OPERATOR.IN],
  valueKind: 'string',
};

const DATE_PROPERTY: TFilterPropertySchema = {
  operators: [EQUALITY_OPERATOR.EXACT, COMPARISON_OPERATOR.RANGE],
  valueKind: 'date',
};

/** Properties, operators and value kinds of Plane's work-item filters. */
export const WORK_ITEM_FILTER_SCHEMA: TFilterSchema<TWorkItemFilterProperty> = {
  state_group: { ...ID_PROPERTY, allowedValues: STATE_GROUP_KEYS },
  priority: { ...ID_PROPERTY, allowedValues: ['urgent', 'high', 'medium', 'low', 'none'] },
  start_date: DATE_PROPERTY,
  target_date: DATE_PROPERTY,
  assignee_id: ID_PROPERTY,
  mention_id: ID_PROPERTY,
  created_by_id: ID_PROPERTY,
  subscriber_id: ID_PROPERTY,
  label_id: ID_PROPERTY,
  state_id: ID_PROPERTY,
  cycle_id: ID_PROPERTY,
  module_id: ID_PROPERTY,
  project_id: ID_PROPERTY,
  created_at: DATE_PROPERTY,
  updated_at: DATE_PROPERTY,
};

// -------- ISSUES --------

export type TFilterValidationIssueCode =
  | 'invalid-node'
  | 'invalid-id'
  | 'duplicate-id'
  | 'invalid-logical-operator'
  | 'empty-group'
  | 'too-deep'
  | 'invalid-property'
  | 'unknown-property'
  | 'unsupported-operator'
  | 'operator-not-allowed'
  | 'empty-value'
  | 'invalid-value'
  | 'value-not-allowed'
  | 'duplicate-value'
  | 'range-null-bound'
  | 'invalid-range'
  | 'inverted-range';

export interface TFilterValidationIssue {
  /** Where the problem is, for example `children[1].value[0]`. */
  readonly path: string;
  readonly code: TFilterValidationIssueCode;
  readonly message: string;
}

export type TFilterValidationResult<P extends TFilterProperty = TFilterProperty> =
  | { readonly valid: true; readonly expression: TFilterExpression<P> }
  | { readonly valid: false; readonly issues: readonly TFilterValidationIssue[] };

export class FilterValidationError extends Error {
  override readonly name = 'FilterValidationError';
  constructor(readonly issues: readonly TFilterValidationIssue[]) {
    super(
      issues.map((issue) => `${issue.path || '(root)'}: ${issue.message}`).join('; ') ||
        'Invalid filter',
    );
  }
}

const issue = (
  path: string,
  code: TFilterValidationIssueCode,
  message: string,
): TFilterValidationIssue => ({ path, code, message });

const join = (path: string, key: string | number): string =>
  typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key;

// -------- OPERATORS AND VALUES --------

export const isSupportedOperator = (operator: unknown): operator is TSupportedOperators =>
  typeof operator === 'string' && (SUPPORTED_OPERATORS as readonly string[]).includes(operator);

const NUMERIC_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const NUMERIC_PARTS = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/**
 * The exact value of a decimal number, without rounding to a double: `digits` are the significant
 * digits with no leading or trailing zeros (empty for zero) and the value is
 * `±0.<digits> × 10^pointIndex`.
 */
export interface TExactDecimal {
  readonly negative: boolean;
  readonly digits: string;
  readonly pointIndex: number;
}

/**
 * The exact decimal value of a finite number, or of a string in plain decimal notation whose number is
 * finite and whose decimal point position is a safe integer; `null` otherwise. A string such as
 * `"9007199254740993"` keeps every digit.
 */
export const parseExactDecimal = (value: unknown): TExactDecimal | null => {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = String(value);
  } else if (typeof value === 'string' && NUMERIC_PATTERN.test(value)) {
    if (!Number.isFinite(Number(value))) return null;
    text = value;
  } else {
    return null;
  }
  const match = NUMERIC_PARTS.exec(text);
  if (!match) return null;
  const [, sign, integer = '', fraction = '', exponentText] = match;
  const exponent = exponentText === undefined ? 0 : Number(exponentText);
  // `1e-99999999999999999999` is a finite number (0) but its exponent cannot be represented exactly.
  if (!Number.isSafeInteger(exponent)) return null;
  const allDigits = integer + fraction;
  const significant = trimLeadingZeros(allDigits);
  const digits = trimTrailingZeros(significant);
  if (digits === '') return { negative: false, digits: '', pointIndex: 0 };
  const leadingZeros = allDigits.length - significant.length;
  // The small part is added to the exponent last, so a result in the safe range is computed exactly;
  // `0.01e-9007199254740991` and `0.001e-9007199254740991` would otherwise round to one position.
  const pointIndex = integer.length - leadingZeros + exponent;
  if (!Number.isSafeInteger(pointIndex)) return null;
  return { negative: sign === '-', digits, pointIndex };
};

/** The exact decimal value of a finite double: its binary value written out in full. */
const exactDecimalOfDouble = (value: number): TExactDecimal | null => {
  // Doubling is exact for a finite non-integer, and at most 1074 doublings make it an integer.
  let scaled = value;
  let halvings = 0;
  while (!Number.isInteger(scaled)) {
    scaled *= 2;
    halvings += 1;
  }
  const mantissa = BigInt(scaled) * 5n ** BigInt(halvings);
  return parseExactDecimal(halvings === 0 ? String(mantissa) : `${String(mantissa)}e-${halvings}`);
};

/** Negative, zero or positive as `a` is less than, equal to or greater than `b`, exactly. */
export const compareExactDecimals = (a: TExactDecimal, b: TExactDecimal): number => {
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  let magnitude: number;
  if (a.digits === '' || b.digits === '') {
    magnitude = (a.digits === '' ? 0 : 1) - (b.digits === '' ? 0 : 1);
  } else if (a.pointIndex !== b.pointIndex) {
    magnitude = a.pointIndex < b.pointIndex ? -1 : 1;
  } else {
    // Same point position and no trailing zeros: the digit strings order like the values.
    magnitude = a.digits === b.digits ? 0 : a.digits < b.digits ? -1 : 1;
  }
  return a.negative ? -magnitude : magnitude;
};

/** One text per exact value: `1`, `1.0`, `"10e-1"` and `1` all give the same key. */
const exactDecimalKey = (decimal: TExactDecimal): string =>
  decimal.digits === ''
    ? '0'
    : `${decimal.negative ? '-' : ''}0.${decimal.digits}e${String(decimal.pointIndex)}`;

/**
 * The number a numeric string stands for when the conversion loses nothing, else `null`. The double's
 * exact value and its printed form must both equal the input, and an integer must be a safe integer:
 * `"1.50"` gives `1.5`, but `"0.1"` (not exactly a double), `"1000000000000000100"` (exactly
 * 1000000000000000128) and `"1000000000000000128"` (printed as 1000000000000000100) give `null`.
 */
export const toExactNumber = (value: string): number | null => {
  const decimal = parseExactDecimal(value);
  if (!decimal) return null;
  const number = Number(value);
  if (Number.isInteger(number) && !Number.isSafeInteger(number)) return null;
  const printed = parseExactDecimal(number);
  const exact = exactDecimalOfDouble(number);
  return printed &&
    exact &&
    compareExactDecimals(decimal, printed) === 0 &&
    compareExactDecimals(decimal, exact) === 0
    ? number
    : null;
};

/** A parsed `range` bound: a timestamp, or an exact decimal number. */
export type TRangeBound =
  | { readonly kind: 'date'; readonly key: ParsedTimestamp }
  | { readonly kind: 'number'; readonly key: TExactDecimal };

/** A comparable key for one `range` bound, or `null` when the bound is malformed. */
export const parseRangeBound = (value: unknown, kind?: TFilterValueKind): TRangeBound | null => {
  if (kind !== 'number' && typeof value === 'string') {
    const parsed = parseTimestamp(value);
    if (parsed) return { kind: 'date', key: parsed };
    if (kind === 'date') return null;
  }
  if (kind === 'date') return null;
  const decimal = parseExactDecimal(value);
  return decimal === null ? null : { kind: 'number', key: decimal };
};

/** Orders two bounds of the same kind; `null` when one is a date and the other a number. */
export const compareRangeBounds = (a: TRangeBound, b: TRangeBound): number | null => {
  if (a.kind === 'date' && b.kind === 'date') return compareTimestamps(a.key, b.key);
  if (a.kind === 'number' && b.kind === 'number') return compareExactDecimals(a.key, b.key);
  return null;
};

/**
 * The text an `in` value item is encoded as, which two items must not share: an exact decimal key for
 * `number` properties, else the string itself or `String(item)` for a number or boolean.
 */
const encodedItemKey = (item: unknown, kind: TFilterValueKind | undefined): string => {
  if (kind === 'number') {
    const decimal = parseExactDecimal(item);
    if (decimal) return exactDecimalKey(decimal);
  }
  return typeof item === 'string' ? item : String(item);
};

const describe = (value: unknown): string =>
  value instanceof Date ? 'a Date object' : value === null ? 'null' : typeof value;

/**
 * The value a property of `kind` compares by: an exact decimal key for `number` (so `"1"`, `"1.0"`
 * and `1` match), `"true"`/`"false"` for `boolean`, else the string. `null` when it has none.
 */
const canonicalValue = (value: unknown, kind: TFilterValueKind): string | null => {
  if (kind === 'number') {
    const decimal = parseExactDecimal(value);
    return decimal ? exactDecimalKey(decimal) : null;
  }
  if (kind === 'boolean') return String(value);
  return typeof value === 'string' ? value : null;
};

const validateScalarKind = (
  value: unknown,
  path: string,
  schema: TFilterPropertySchema | undefined,
): TFilterValidationIssue[] => {
  if (value === null || value === undefined) {
    return [issue(path, 'empty-value', 'Value is missing')];
  }
  if (value instanceof Date) {
    return [
      issue(path, 'invalid-value', 'Date objects are not accepted; pass a YYYY-MM-DD string'),
    ];
  }
  if (typeof value === 'string' && value.trim() === '') {
    return [issue(path, 'empty-value', 'Value is an empty string')];
  }
  const kind = schema?.valueKind;
  switch (kind) {
    case undefined:
      if (typeof value === 'string' || typeof value === 'boolean') return [];
      if (typeof value === 'number' && Number.isFinite(value)) return [];
      return [issue(path, 'invalid-value', `Value is ${describe(value)}, not a filter value`)];
    case 'string':
      return typeof value === 'string'
        ? []
        : [issue(path, 'invalid-value', `Value is ${describe(value)}, expected a string`)];
    case 'number':
      return parseExactDecimal(value) === null
        ? [issue(path, 'invalid-value', 'Value is not a finite number')]
        : [];
    case 'boolean':
      return typeof value === 'boolean' || value === 'true' || value === 'false'
        ? []
        : [issue(path, 'invalid-value', 'Value is not a boolean')];
    case 'date':
      return typeof value === 'string' && parseTimestamp(value)
        ? []
        : [
            issue(
              path,
              'invalid-value',
              'Value is not a YYYY-MM-DD date or timestamp (years 0000-9999)',
            ),
          ];
  }
};

const validateScalar = (
  value: unknown,
  path: string,
  schema: TFilterPropertySchema | undefined,
): TFilterValidationIssue[] => {
  const issues = validateScalarKind(value, path, schema);
  return issues.length > 0 ? issues : validateAllowed(value, path, schema);
};

const validateAllowed = (
  value: unknown,
  path: string,
  schema: TFilterPropertySchema | undefined,
): TFilterValidationIssue[] => {
  if (!schema?.allowedValues) return [];
  const kind = schema.valueKind;
  const canonical = canonicalValue(value, kind);
  const allowed = schema.allowedValues.some(
    (entry) => canonical !== null && canonicalValue(entry, kind) === canonical,
  );
  return allowed
    ? []
    : [issue(path, 'value-not-allowed', `${JSON.stringify(value)} is not an allowed value`)];
};

const validateRange = (
  value: unknown,
  path: string,
  schema: TFilterPropertySchema | undefined,
): TFilterValidationIssue[] => {
  if (!Array.isArray(value)) {
    return [issue(path, 'invalid-range', 'A range value must be an array of two bounds')];
  }
  const boundIssues: TFilterValidationIssue[] = [];
  // An index loop, not flatMap: flatMap skips the holes of a sparse array such as `[, '2024-01-01']`.
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) {
      boundIssues.push(
        issue(join(path, index), 'range-null-bound', 'A range bound is missing (array hole)'),
      );
    } else if (value[index] === null || value[index] === undefined) {
      boundIssues.push(
        issue(join(path, index), 'range-null-bound', 'A range bound is null or undefined'),
      );
    }
  }
  if (boundIssues.length > 0) return boundIssues;
  if (value.length !== 2) {
    return [issue(path, 'invalid-range', `A range needs exactly two bounds, got ${value.length}`)];
  }
  const kind = schema?.valueKind;
  if (kind === 'string' || kind === 'boolean') {
    return [issue(path, 'invalid-range', `A ${kind} property cannot use a range`)];
  }
  const [rawStart, rawEnd] = value as [unknown, unknown];
  const start = parseRangeBound(rawStart, kind);
  const end = parseRangeBound(rawEnd, kind);
  const issues: TFilterValidationIssue[] = [];
  if (!start) issues.push(issue(join(path, 0), 'invalid-range', 'Range start is malformed'));
  if (!end) issues.push(issue(join(path, 1), 'invalid-range', 'Range end is malformed'));
  if (!start || !end) return issues;
  const order = compareRangeBounds(start, end);
  if (order === null) {
    return [issue(path, 'invalid-range', 'Range bounds must both be dates or both be numbers')];
  }
  if (order > 0) {
    return [issue(path, 'inverted-range', 'Range start is after range end')];
  }
  return [
    ...validateAllowed(rawStart, join(path, 0), schema),
    ...validateAllowed(rawEnd, join(path, 1), schema),
  ];
};

/** Issues with a condition value for its operator; an empty value is an issue too. */
export const validateConditionValue = (
  operator: TSupportedOperators,
  value: unknown,
  schema?: TFilterPropertySchema,
  path = 'value',
): TFilterValidationIssue[] => {
  switch (operator) {
    case EQUALITY_OPERATOR.EXACT:
      if (Array.isArray(value)) {
        return [issue(path, 'invalid-value', 'The exact operator takes one value, not an array')];
      }
      return validateScalar(value, path, schema);
    case COLLECTION_OPERATOR.IN: {
      if (!Array.isArray(value)) {
        return [issue(path, 'invalid-value', 'The in operator takes an array of values')];
      }
      if (value.length === 0) return [issue(path, 'empty-value', 'The value list is empty')];
      const issues: TFilterValidationIssue[] = [];
      // An index loop, not flatMap: flatMap skips the holes of a sparse array such as `[, 'a']`.
      for (let index = 0; index < value.length; index += 1) {
        if (!(index in value)) {
          issues.push(issue(join(path, index), 'empty-value', 'Value is missing (array hole)'));
        } else {
          issues.push(...validateScalar(value[index], join(path, index), schema));
        }
      }
      if (issues.length > 0) return issues;
      // Items are compared as they are encoded, so `[1, '1']` (both `1` on the wire) is a duplicate.
      const seen = new Set<string>();
      for (const [index, item] of (value as unknown[]).entries()) {
        const key = encodedItemKey(item, schema?.valueKind);
        if (seen.has(key)) {
          issues.push(issue(join(path, index), 'duplicate-value', 'Value is listed twice'));
        }
        seen.add(key);
      }
      return issues;
    }
    case COMPARISON_OPERATOR.RANGE:
      return validateRange(value, path, schema);
  }
};

/**
 * Throws `FilterValidationError` unless `value` is empty (`null`, `undefined` or `[]`, the state of a
 * condition the user has not filled in yet) or a well-formed value for `operator`. A `range` value
 * with a `null` or `undefined` bound is never accepted.
 */
export const assertConditionValueShape = (operator: unknown, value: unknown): void => {
  if (!isSupportedOperator(operator)) {
    throw new FilterValidationError([
      issue('operator', 'unsupported-operator', `Unsupported operator ${JSON.stringify(operator)}`),
    ]);
  }
  if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) return;
  const issues = validateConditionValue(operator, value);
  if (issues.length > 0) throw new FilterValidationError(issues);
};

// -------- EXPRESSIONS --------

export interface TFilterValidationOptions<P extends string = string> {
  /** Allowed properties with their operators and value kinds. Without it any property is accepted. */
  schema?: TFilterSchema<P>;
  /** Accept conditions whose value is still empty (an expression being edited). */
  allowEmptyValues?: boolean;
  /** Deepest allowed nesting of groups. Defaults to 32. */
  maxDepth?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Issues with one condition node's property, operator and value. */
export const validateFilterCondition = (
  condition: { property: unknown; operator: unknown; value: unknown },
  options: TFilterValidationOptions = {},
  path = '',
): TFilterValidationIssue[] => {
  const { property, operator, value } = condition;
  if (typeof property !== 'string' || property.length === 0) {
    return [
      issue(join(path, 'property'), 'invalid-property', 'Property must be a non-empty string'),
    ];
  }
  const schema = options.schema;
  const propertySchema = schema && Object.hasOwn(schema, property) ? schema[property] : undefined;
  if (schema && !propertySchema) {
    return [
      issue(
        join(path, 'property'),
        'unknown-property',
        `Unknown property ${JSON.stringify(property)}`,
      ),
    ];
  }
  if (!isSupportedOperator(operator)) {
    return [
      issue(
        join(path, 'operator'),
        'unsupported-operator',
        `Unsupported operator ${JSON.stringify(operator)}`,
      ),
    ];
  }
  if (propertySchema && !propertySchema.operators.includes(operator)) {
    return [
      issue(
        join(path, 'operator'),
        'operator-not-allowed',
        `Operator ${operator} is not allowed for ${property}`,
      ),
    ];
  }
  if (options.allowEmptyValues) {
    const isEmpty =
      value === null || value === undefined || (Array.isArray(value) && value.length === 0);
    if (isEmpty) return [];
  }
  return validateConditionValue(operator, value, propertySchema, join(path, 'value'));
};

/**
 * Validates an untrusted filter expression: node shape, unique non-empty ids, AND groups with at least
 * one child, nesting depth, and every condition (see `validateFilterCondition`).
 */
export const validateFilterExpression = <P extends string = string>(
  expression: unknown,
  options: TFilterValidationOptions<P> = {},
): TFilterValidationResult<P> => {
  const maxDepth = options.maxDepth ?? 32;
  const issues: TFilterValidationIssue[] = [];
  const ids = new Set<string>();

  const visit = (node: unknown, path: string, depth: number): void => {
    if (!isRecord(node)) {
      issues.push(issue(path, 'invalid-node', 'Node must be an object'));
      return;
    }
    if (depth > maxDepth) {
      issues.push(issue(path, 'too-deep', `Groups are nested deeper than ${maxDepth}`));
      return;
    }
    if (typeof node.id !== 'string' || node.id.length === 0) {
      issues.push(issue(join(path, 'id'), 'invalid-id', 'Node id must be a non-empty string'));
    } else if (ids.has(node.id)) {
      issues.push(issue(join(path, 'id'), 'duplicate-id', `Node id ${node.id} is used twice`));
    } else {
      ids.add(node.id);
    }
    if (node.type === FILTER_NODE_TYPE.CONDITION) {
      issues.push(
        ...validateFilterCondition(
          { property: node.property, operator: node.operator, value: node.value },
          options,
          path,
        ),
      );
      return;
    }
    if (node.type !== FILTER_NODE_TYPE.GROUP) {
      issues.push(
        issue(join(path, 'type'), 'invalid-node', 'Node type must be condition or group'),
      );
      return;
    }
    if (node.logicalOperator !== LOGICAL_OPERATOR.AND) {
      issues.push(
        issue(
          join(path, 'logicalOperator'),
          'invalid-logical-operator',
          'Group operator must be and',
        ),
      );
      return;
    }
    if (!Array.isArray(node.children) || node.children.length === 0) {
      issues.push(
        issue(join(path, 'children'), 'empty-group', 'Group must have at least one child'),
      );
      return;
    }
    const children = node.children as unknown[];
    // An index loop, not forEach: forEach skips the holes of a sparse array such as `Array(1)`.
    for (let index = 0; index < children.length; index += 1) {
      const childPath = join(join(path, 'children'), index);
      if (index in children) visit(children[index], childPath, depth + 1);
      else issues.push(issue(childPath, 'invalid-node', 'Group child is missing (array hole)'));
    }
  };

  visit(expression, '', 0);
  return issues.length === 0
    ? { valid: true, expression: expression as TFilterExpression<P> }
    : { valid: false, issues };
};

/** Throws `FilterValidationError` unless `expression` passes `validateFilterExpression`. */
export const assertValidFilterExpression = <P extends string = string>(
  expression: unknown,
  options: TFilterValidationOptions<P> = {},
): TFilterExpression<P> => {
  const result = validateFilterExpression(expression, options);
  if (!result.valid) throw new FilterValidationError(result.issues);
  return result.expression;
};
