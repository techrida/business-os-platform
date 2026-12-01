/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): the `WorkItemFiltersAdapter` in
// packages/shared-state/src/store/work-item-filters/adapter.ts (the external `{ "and": [...] }` /
// `{ "<property>__<operator>": "<value>" }` format of packages/types/src/view-props.ts).
// Modified for Business OS, 2026-12: values are escaped so commas survive a round trip. Plane joined
// array values with "," and split every multi-value string on ",", trimming items, dropping empty ones
// and collapsing a one-item list to a scalar, so a value containing a comma was split into several.
// Here `\` is written `\\` and `,` is written `\,` inside each item, items are joined by unescaped
// commas, multi-value operators always decode to an array, and an `exact` value keeps its commas.
// Decoding is strict (unknown keys, operators, bad escapes and invalid values throw
// `FilterCodecError`) and validates against a schema; adds JSON and URL query-parameter forms.
// Encoding validates the whole expression first (optionally against a schema; the adapter always uses
// the work-item schema), so a malformed value such as a `[null, null]` range is rejected instead of
// being pruned as unset. With a schema, decoding turns `number` and `boolean` items back into numbers
// (when no precision is lost) and booleans.
// A server that reads these filters must decode them with this codec, not a plain split(',').

import { LOGICAL_OPERATOR } from '../types/rich-filters.js';
import type {
  IFilterAdapter,
  TFilterExpression,
  TFilterProperty,
  TFilterValue,
  TSupportedOperators,
} from '../types/rich-filters.js';
import type { SingleOrArray } from '../types/utils.js';
import type { TWorkItemFilterExpression } from '../types/view-props.js';
import { isAndGroupNode, isConditionNode } from './guards.js';
import { createAndGroupNode, createConditionNode } from './nodes.js';
import type { TNodeFactoryOptions } from './nodes.js';
import { isMultiValueOperator } from './operators.js';
import { sanitizeAndStabilizeExpression } from './transformation.js';
import {
  FilterValidationError,
  WORK_ITEM_FILTER_SCHEMA,
  isSupportedOperator,
  toExactNumber,
  validateConditionValue,
  validateFilterExpression,
} from './validators.js';
import type { TFilterSchema, TFilterValidationIssue, TFilterValueKind } from './validators.js';

/** A filter that cannot be encoded or decoded. */
export class FilterCodecError extends Error {
  override readonly name = 'FilterCodecError';
  constructor(
    message: string,
    readonly issues: readonly TFilterValidationIssue[] = [],
  ) {
    super(message);
  }
}

/** A value in the external format. */
export type TExternalFilterValue = string | number | boolean;

/** Separator between property and operator in an external condition key. */
export const CONDITION_KEY_SEPARATOR = '__';

// -------- VALUE ESCAPING --------

/** Escapes one item: `\` becomes `\\` and `,` becomes `\,`. */
export const escapeFilterValueItem = (item: string): string =>
  item.replace(/\\/g, '\\\\').replace(/,/g, '\\,');

/**
 * Splits an encoded value on unescaped commas and unescapes each item. Throws `FilterCodecError` for
 * a dangling `\` or an escape other than `\\` and `\,`.
 */
export const splitEscapedFilterValue = (encoded: string): string[] => {
  const items: string[] = [];
  let current = '';
  for (let index = 0; index < encoded.length; index += 1) {
    const char = encoded.charAt(index);
    if (char === '\\') {
      const next = encoded.charAt(index + 1);
      if (next !== '\\' && next !== ',') {
        throw new FilterCodecError(`Invalid escape at position ${index} in filter value`);
      }
      current += next;
      index += 1;
    } else if (char === ',') {
      items.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  items.push(current);
  return items;
};

const encodeItem = (item: unknown, path: string): string => {
  if (typeof item === 'string') return escapeFilterValueItem(item);
  if (typeof item === 'number' && Number.isFinite(item)) return String(item);
  if (typeof item === 'boolean') return String(item);
  throw new FilterCodecError(`${path}: cannot encode ${typeof item} as a filter value`);
};

/**
 * Encodes a condition value for the external format. The value must be complete and well formed for
 * the operator (no empty values, no `null`/`undefined` range bounds); `exact` numbers and booleans
 * pass through unchanged.
 */
export const encodeFilterValue = (
  operator: TSupportedOperators,
  value: SingleOrArray<TFilterValue>,
): TExternalFilterValue => {
  const issues = validateConditionValue(operator, value);
  if (issues.length > 0) {
    throw new FilterCodecError(
      `Cannot encode ${operator} value: ${issues[0]?.message ?? ''}`,
      issues,
    );
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => encodeItem(item, `value[${index}]`)).join(',');
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return encodeItem(value, 'value');
};

/**
 * Decoded items in the type their property holds: for a `boolean` property, `"true"`/`"false"` become
 * booleans; for a `number` property, numeric text becomes numbers when no precision is lost. All items
 * convert or none do (they then stay strings, for validation to accept or reject), so an array never
 * mixes types and a bound such as `"9007199254740993"` keeps every digit.
 */
const coerceDecodedItems = (
  items: string[],
  kind: TFilterValueKind | undefined,
): string[] | number[] | true[] => {
  if (kind === 'boolean' && items.every((item) => item === 'true' || item === 'false')) {
    // `SingleOrArray` distributes over `true | false`, so a list that holds both needs this cast.
    return items.map((item) => item === 'true') as true[];
  }
  if (kind === 'number') {
    const numbers = items.map(toExactNumber);
    if (numbers.every((item): item is number => item !== null)) return numbers;
  }
  return items;
};

/**
 * Decodes an external value. Multi-value operators always give an array; `exact` gives one item and
 * rejects an unescaped comma. With `kind`, items of a `number` or `boolean` property are converted
 * back to that type (see `coerceDecodedItems`). Throws `FilterCodecError` for malformed input.
 */
export const decodeFilterValue = (
  operator: TSupportedOperators,
  raw: unknown,
  kind?: TFilterValueKind,
): SingleOrArray<TFilterValue> => {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new FilterCodecError('Filter value is not a finite number');
    return isMultiValueOperator(operator) ? [raw] : raw;
  }
  if (typeof raw === 'boolean') {
    if (!isMultiValueOperator(operator)) return raw;
    return raw ? [true] : [false];
  }
  if (typeof raw !== 'string') throw new FilterCodecError(`Filter value is ${typeof raw}`);
  const items = coerceDecodedItems(splitEscapedFilterValue(raw), kind);
  if (isMultiValueOperator(operator)) return items;
  if (items.length !== 1) {
    throw new FilterCodecError('An exact filter value has an unescaped comma');
  }
  return items[0];
};

// -------- EXTERNAL FORMAT --------

export interface TFilterEncodeOptions {
  /** When set, every property, operator and value must match it. Without it any property is written. */
  schema?: TFilterSchema<string>;
  /** Deepest allowed nesting of groups. Defaults to 32. */
  maxDepth?: number;
}

/**
 * The external (`{ "and": [...] }`) form of an expression. The expression is validated first (against
 * `options.schema` when given): conditions not filled in yet (`null`, `undefined` or `[]`) are allowed
 * and dropped, and an empty result is `{}`; any other malformed value, such as a `[null, null]` range,
 * throws `FilterCodecError` rather than being dropped, which would widen the filter.
 */
export const toExternalFilter = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
  options: TFilterEncodeOptions = {},
): TWorkItemFilterExpression => {
  if (expression === null) return {};
  const validation = validateFilterExpression(expression, {
    ...(options.schema === undefined ? {} : { schema: options.schema }),
    allowEmptyValues: true,
    maxDepth: options.maxDepth ?? 32,
  });
  if (!validation.valid) {
    throw new FilterCodecError(
      `Cannot encode filter: ${validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      validation.issues,
    );
  }
  // Validation ran first, so pruning here only removes conditions that are genuinely unset.
  const sanitized = sanitizeAndStabilizeExpression(expression);
  if (!sanitized) return {};

  const convert = (node: TFilterExpression<P>): Record<string, unknown> => {
    if (isConditionNode(node)) {
      if (node.property.length === 0) throw new FilterCodecError('Filter property is empty');
      return {
        [`${node.property}${CONDITION_KEY_SEPARATOR}${node.operator}`]: encodeFilterValue(
          node.operator,
          node.value,
        ),
      };
    }
    if (isAndGroupNode(node)) return { [LOGICAL_OPERATOR.AND]: node.children.map(convert) };
    throw new FilterCodecError('Unknown filter node type');
  };

  return convert(sanitized);
};

export interface TFilterDecodeOptions<P extends string = string> extends TNodeFactoryOptions {
  /** Allowed properties. Defaults to `WORK_ITEM_FILTER_SCHEMA`. */
  schema?: TFilterSchema<P>;
  /** Deepest allowed nesting of groups. Defaults to 32. */
  maxDepth?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const splitConditionKey = (key: string): { property: string; operator: string } | null => {
  const index = key.lastIndexOf(CONDITION_KEY_SEPARATOR);
  if (index <= 0 || index === key.length - CONDITION_KEY_SEPARATOR.length) return null;
  return {
    property: key.substring(0, index),
    operator: key.substring(index + CONDITION_KEY_SEPARATOR.length),
  };
};

/**
 * Parses the external form into a filter tree with new node ids, or `null` for `{}`, `null` or
 * `undefined`. The result is validated against `options.schema`; any problem throws `FilterCodecError`.
 */
export const toInternalFilter = <P extends string = string>(
  external: unknown,
  options: TFilterDecodeOptions<P> = {},
): TFilterExpression<P> | null => {
  if (external === null || external === undefined) return null;
  if (!isRecord(external)) throw new FilterCodecError('Filter must be an object');
  if (Object.keys(external).length === 0) return null;

  const maxDepth = options.maxDepth ?? 32;
  const schema = options.schema ?? (WORK_ITEM_FILTER_SCHEMA as unknown as TFilterSchema<P>);
  const factory: TNodeFactoryOptions =
    options.generateId === undefined ? {} : { generateId: options.generateId };

  const convert = (data: unknown, path: string, depth: number): TFilterExpression<string> => {
    if (depth > maxDepth) throw new FilterCodecError(`${path}: groups are nested too deeply`);
    if (!isRecord(data)) throw new FilterCodecError(`${path}: expression must be an object`);
    const keys = Object.keys(data);
    if (keys.length !== 1) {
      throw new FilterCodecError(
        `${path}: expression must have exactly one key, got ${keys.length}`,
      );
    }
    const [key] = keys as [string];
    const raw = data[key];

    if (key === LOGICAL_OPERATOR.AND) {
      if (!Array.isArray(raw) || raw.length === 0) {
        throw new FilterCodecError(`${path}: an and group needs at least one expression`);
      }
      return createAndGroupNode(
        raw.map((child: unknown, index) => convert(child, `${path}.and[${index}]`, depth + 1)),
        factory,
      );
    }

    const parts = splitConditionKey(key);
    if (!parts)
      throw new FilterCodecError(`${path}: ${JSON.stringify(key)} is not a condition key`);
    const { property, operator } = parts;
    if (!isSupportedOperator(operator)) {
      throw new FilterCodecError(`${path}: unsupported operator ${JSON.stringify(operator)}`);
    }
    const propertySchema = Object.hasOwn(schema, property) ? schema[property as P] : undefined;
    try {
      return createConditionNode(
        { property, operator, value: decodeFilterValue(operator, raw, propertySchema?.valueKind) },
        factory,
      );
    } catch (error) {
      if (error instanceof FilterValidationError) {
        throw new FilterCodecError(`${path}: ${error.message}`, error.issues);
      }
      throw error;
    }
  };

  const expression = convert(external, '$', 0);
  const result = validateFilterExpression<P>(expression, { schema, maxDepth });
  if (!result.valid) {
    throw new FilterCodecError(
      `Invalid filter: ${result.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      result.issues,
    );
  }
  return result.expression;
};

// -------- STRING AND QUERY-PARAMETER FORMS --------

/** JSON text of the external form (`{}` when there is no filter). */
export const serializeFilterExpression = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
  options: TFilterEncodeOptions = {},
): string => JSON.stringify(toExternalFilter(expression, options));

/** Parses JSON text written by `serializeFilterExpression`. Throws `FilterCodecError`. */
export const deserializeFilterExpression = <P extends string = string>(
  text: string,
  options: TFilterDecodeOptions<P> = {},
): TFilterExpression<P> | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new FilterCodecError('Filter text is not valid JSON');
  }
  return toInternalFilter(parsed, options);
};

/** Query parameter that carries the serialized filter. */
export const FILTERS_QUERY_PARAM = 'filters';

/**
 * Sets (or, for an empty filter, deletes) the filter parameter on a copy of `params` and returns it.
 */
export const toFilterSearchParams = <P extends TFilterProperty>(
  expression: TFilterExpression<P> | null,
  params: URLSearchParams | string = '',
  key: string = FILTERS_QUERY_PARAM,
  options: TFilterEncodeOptions = {},
): URLSearchParams => {
  const next = new URLSearchParams(params);
  const serialized = serializeFilterExpression(expression, options);
  if (serialized === '{}') next.delete(key);
  else next.set(key, serialized);
  return next;
};

/** Reads the filter parameter; `null` when it is absent or empty. Throws `FilterCodecError`. */
export const fromFilterSearchParams = <P extends string = string>(
  params: URLSearchParams | string,
  options: TFilterDecodeOptions<P> & { key?: string } = {},
): TFilterExpression<P> | null => {
  const { key = FILTERS_QUERY_PARAM, ...decodeOptions } = options;
  const value = new URLSearchParams(params).get(key);
  if (value === null || value === '') return null;
  return deserializeFilterExpression(value, decodeOptions);
};

/**
 * Plane's adapter interface over the strict codec. Both directions check `WORK_ITEM_FILTER_SCHEMA`, so
 * the adapter never writes a filter it cannot read back; both throw `FilterCodecError`.
 */
export const workItemFiltersAdapter: IFilterAdapter<string, TWorkItemFilterExpression> = {
  toInternal: (externalFilter) => toInternalFilter(externalFilter),
  toExternal: (internalFilter) =>
    toExternalFilter(internalFilter, { schema: WORK_ITEM_FILTER_SCHEMA }),
};
