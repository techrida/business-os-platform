// Work-item filters arrive as a pm-core rich-filter expression (the `filters` query parameter, or a saved view's
// `filters` map) and become one drizzle predicate over `pm_work_items`. The translation is pure: no database
// reads, no tenant or project scoping and no archived rule; the caller ANDs those in. Every value is a bound
// parameter and every property maps to a fixed fragment, so nothing from the request is spliced into SQL text.
//
// Errors are 422 `unprocessable` with `details.rule` set:
// - `invalid_filter`: the text is not JSON, a key is not `<property>__<operator>` of the work-item schema, a value
//   is malformed for its operator, an id is not a UUID, or a date is not a `YYYY-MM-DD` calendar date. These are
//   checked here because a bad uuid or date reaching Postgres would surface as a 500.
// - `unsupported_filter`: a property the schema knows but this API cannot answer (mentions, subscribers, and
//   project, which the route already fixes).
//
// Value formats (wire form `{"and":[{"<property>__<operator>":"<value>"}]}`; `in` and `range` items are joined by
// unescaped commas, see pm-core's codec):
// - ids (state_id, assignee_id, label_id, cycle_id, module_id, created_by_id): UUIDs, `exact` or `in`.
// - state_group and priority: the schema's allowed words, `exact` or `in`.
// - start_date and target_date: `YYYY-MM-DD`, `exact` or an inclusive `range` `from,to`.
// - created_at and updated_at: `YYYY-MM-DD` whole days in UTC (the API has no per-tenant business day yet),
//   `exact` or an inclusive `range` of days; timestamps are refused so a day never depends on a client's zone.
//
// The fragment names `pm_work_items` by its schema-qualified table name, so the outer query must select from the
// unaliased `pmWorkItems` table.
import { PM_FILTER_PROPERTIES, PmViewFiltersSchema } from '@bos/contracts';
import {
  pmCycleWorkItems,
  pmStates,
  pmWorkItemAssignees,
  pmWorkItemLabels,
  pmWorkItems,
} from '@bos/db';
import {
  COLLECTION_OPERATOR,
  COMPARISON_OPERATOR,
  EQUALITY_OPERATOR,
  FilterCodecError,
  FilterValidationError,
  WORK_ITEM_FILTER_SCHEMA,
  assertValidFilterExpression,
  createAndGroupNode,
  createConditionNode,
  deserializeFilterExpression,
  getGroupChildren,
  isConditionNode,
  type SingleOrArray,
  type TFilterConditionNode,
  type TFilterExpression,
  type TFilterValue,
  type TSupportedOperators,
  type TWorkItemFilterProperty,
} from '@bos/pm-core';
import { sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { unprocessable } from '../pm-errors';

/** A saved view's `filters` column: the contracts allowlist of property to values. */
export type PmViewFilters = Partial<Record<(typeof PM_FILTER_PROPERTIES)[number], string[]>>;

const FIELD = 'filters';

function invalidFilter(message: string): never {
  throw unprocessable(FIELD, 'invalid_filter', message);
}

function unsupportedFilter(property: string): never {
  throw unprocessable(FIELD, 'unsupported_filter', `Filtering by ${property} is not supported.`);
}

// Postgres accepts looser uuid spellings, but one strict form keeps the 422 boundary obvious.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function asString(value: unknown, property: string): string {
  if (typeof value !== 'string') invalidFilter(`${property} needs text values.`);
  return value;
}

function asStrings(value: SingleOrArray<TFilterValue>, property: string): string[] {
  if (!Array.isArray(value)) invalidFilter(`${property} needs a list of values.`);
  return (value as readonly unknown[]).map((item) => asString(item, property));
}

function asUuid(value: unknown, property: string): string {
  const text = asString(value, property);
  if (!UUID_PATTERN.test(text))
    invalidFilter(`${property} needs ids, got ${JSON.stringify(text)}.`);
  return text;
}

// pm-core also accepts timestamps and year 0000; a Postgres date rejects year 0 and a timestamp has no single day.
function asDate(value: unknown, property: string): string {
  const text = asString(value, property);
  const match = DATE_PATTERN.exec(text);
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const probe = new Date(0);
    probe.setUTCFullYear(year, month - 1, day);
    if (
      year >= 1 &&
      probe.getUTCFullYear() === year &&
      probe.getUTCMonth() === month - 1 &&
      probe.getUTCDate() === day
    ) {
      return text;
    }
  }
  return invalidFilter(`${property} needs YYYY-MM-DD dates, got ${JSON.stringify(text)}.`);
}

function asRange(value: SingleOrArray<TFilterValue>, property: string): [string, string] {
  if (!Array.isArray(value) || value.length !== 2) {
    invalidFilter(`${property} needs a [from, to] range.`);
  }
  return [asDate(value[0], property), asDate(value[1], property)];
}

function matchUuid(
  column: AnyPgColumn,
  operator: TSupportedOperators,
  value: SingleOrArray<TFilterValue>,
  property: string,
): SQL {
  if (operator === EQUALITY_OPERATOR.EXACT) {
    return sql`${column} = ${asUuid(value, property)}::uuid`;
  }
  if (operator === COLLECTION_OPERATOR.IN) {
    const ids = asStrings(value, property).map((item) => asUuid(item, property));
    // One array parameter, so a long list cannot run into the bind-parameter limit.
    return sql`${column} = ANY(${sql.param(ids)}::uuid[])`;
  }
  return invalidFilter(`${property} cannot use ${operator}.`);
}

function matchText(
  column: AnyPgColumn,
  operator: TSupportedOperators,
  value: SingleOrArray<TFilterValue>,
  property: string,
): SQL {
  if (operator === EQUALITY_OPERATOR.EXACT) {
    return sql`${column} = ${asString(value, property)}::text`;
  }
  if (operator === COLLECTION_OPERATOR.IN) {
    return sql`${column} = ANY(${sql.param(asStrings(value, property))}::text[])`;
  }
  return invalidFilter(`${property} cannot use ${operator}.`);
}

function matchDate(
  column: AnyPgColumn,
  operator: TSupportedOperators,
  value: SingleOrArray<TFilterValue>,
  property: string,
): SQL {
  if (operator === EQUALITY_OPERATOR.EXACT) {
    return sql`${column} = ${asDate(value, property)}::date`;
  }
  if (operator === COMPARISON_OPERATOR.RANGE) {
    const [from, to] = asRange(value, property);
    return sql`(${column} >= ${from}::date AND ${column} <= ${to}::date)`;
  }
  return invalidFilter(`${property} cannot use ${operator}.`);
}

// A half-open UTC interval keeps the timestamptz column comparable to an index instead of casting every row.
function matchDay(
  column: AnyPgColumn,
  operator: TSupportedOperators,
  value: SingleOrArray<TFilterValue>,
  property: string,
): SQL {
  let from: string;
  let to: string;
  if (operator === EQUALITY_OPERATOR.EXACT) {
    from = asDate(value, property);
    to = from;
  } else if (operator === COMPARISON_OPERATOR.RANGE) {
    [from, to] = asRange(value, property);
  } else {
    return invalidFilter(`${property} cannot use ${operator}.`);
  }
  return sql`(${column} >= (${from}::timestamp AT TIME ZONE 'UTC') AND ${column} < ((${to}::timestamp + INTERVAL '1 day') AT TIME ZONE 'UTC'))`;
}

function conditionToSql(node: TFilterConditionNode<string, TFilterValue>): SQL {
  const { property, operator, value } = node;
  switch (property as TWorkItemFilterProperty) {
    case 'state_id':
      return matchUuid(pmWorkItems.stateId, operator, value, property);
    case 'module_id':
      return matchUuid(pmWorkItems.milestoneId, operator, value, property);
    case 'created_by_id':
      return matchUuid(pmWorkItems.createdBy, operator, value, property);
    case 'priority':
      return matchText(pmWorkItems.priority, operator, value, property);
    case 'state_group':
      return sql`EXISTS (SELECT 1 FROM ${pmStates} WHERE ${pmStates.tenantId} = ${pmWorkItems.tenantId} AND ${pmStates.id} = ${pmWorkItems.stateId} AND ${matchText(pmStates.group, operator, value, property)})`;
    case 'assignee_id':
      return sql`EXISTS (SELECT 1 FROM ${pmWorkItemAssignees} WHERE ${pmWorkItemAssignees.tenantId} = ${pmWorkItems.tenantId} AND ${pmWorkItemAssignees.workItemId} = ${pmWorkItems.id} AND ${matchUuid(pmWorkItemAssignees.userId, operator, value, property)})`;
    case 'label_id':
      return sql`EXISTS (SELECT 1 FROM ${pmWorkItemLabels} WHERE ${pmWorkItemLabels.tenantId} = ${pmWorkItems.tenantId} AND ${pmWorkItemLabels.workItemId} = ${pmWorkItems.id} AND ${matchUuid(pmWorkItemLabels.labelId, operator, value, property)})`;
    case 'cycle_id':
      return sql`EXISTS (SELECT 1 FROM ${pmCycleWorkItems} WHERE ${pmCycleWorkItems.tenantId} = ${pmWorkItems.tenantId} AND ${pmCycleWorkItems.workItemId} = ${pmWorkItems.id} AND ${matchUuid(pmCycleWorkItems.cycleId, operator, value, property)})`;
    case 'start_date':
      return matchDate(pmWorkItems.startDate, operator, value, property);
    case 'target_date':
      return matchDate(pmWorkItems.targetDate, operator, value, property);
    case 'created_at':
      return matchDay(pmWorkItems.createdAt, operator, value, property);
    case 'updated_at':
      return matchDay(pmWorkItems.updatedAt, operator, value, property);
    case 'mention_id':
    case 'subscriber_id':
    case 'project_id':
      return unsupportedFilter(property);
    default:
      // Validation against the schema already refuses unknown properties; this keeps the switch total.
      return invalidFilter(`Unknown filter property ${JSON.stringify(property)}.`);
  }
}

function expressionToSql(node: TFilterExpression<string>): SQL {
  if (isConditionNode(node)) return conditionToSql(node);
  const parts = getGroupChildren(node).map(expressionToSql);
  return sql`(${sql.join(parts, sql` AND `)})`;
}

/**
 * The predicate for a pm-core filter expression, or `undefined` for `null` (no filter). The expression is
 * validated against the work-item schema first, so a caller may pass one built in code or read from storage.
 */
export function workItemExpressionToSql(expr: TFilterExpression<string> | null): SQL | undefined {
  if (expr === null) return undefined;
  let valid: TFilterExpression<string>;
  try {
    valid = assertValidFilterExpression(expr, { schema: WORK_ITEM_FILTER_SCHEMA });
  } catch (error) {
    if (error instanceof FilterValidationError) invalidFilter(error.message);
    throw error;
  }
  return expressionToSql(valid);
}

/**
 * The predicate for the `filters` query parameter (JSON text of the external expression form). `undefined`,
 * an empty string, `{}` and `null` mean no filter and give `undefined`.
 */
export function workItemFilterToSql(encoded: string | undefined): SQL | undefined {
  if (encoded === undefined || encoded.trim() === '') return undefined;
  let expr: TFilterExpression<string> | null;
  try {
    expr = deserializeFilterExpression(encoded, { schema: WORK_ITEM_FILTER_SCHEMA });
  } catch (error) {
    if (error instanceof FilterCodecError || error instanceof FilterValidationError) {
      invalidFilter(error.message);
    }
    throw error;
  }
  return workItemExpressionToSql(expr);
}

const VIEW_LIST_PROPERTIES = {
  state: 'state_id',
  state_group: 'state_group',
  priority: 'priority',
  assignees: 'assignee_id',
  labels: 'label_id',
  cycle: 'cycle_id',
  milestone: 'module_id',
} as const satisfies Partial<Record<keyof PmViewFilters, TWorkItemFilterProperty>>;

const VIEW_RANGE_PROPERTIES = {
  start_date: 'start_date',
  target_date: 'target_date',
} as const satisfies Partial<Record<keyof PmViewFilters, TWorkItemFilterProperty>>;

/**
 * A saved view's `filters` map as one AND group: list keys become `in` conditions (duplicates dropped, an
 * empty list ignored) and `start_date`/`target_date` must be exactly `["YYYY-MM-DD", "YYYY-MM-DD"]`, an
 * inclusive range. `null` when nothing is set, because an AND group needs at least one child. The input is
 * re-parsed with the contracts schema since it comes back from a jsonb column.
 */
export function viewFiltersToExpression(
  filters: PmViewFilters,
): TFilterExpression<TWorkItemFilterProperty> | null {
  const parsed = PmViewFiltersSchema.safeParse(filters);
  if (!parsed.success) invalidFilter('The saved view has malformed filters.');
  const map: PmViewFilters = parsed.data;
  const children: TFilterExpression<TWorkItemFilterProperty>[] = [];
  try {
    for (const key of PM_FILTER_PROPERTIES) {
      const values = map[key];
      if (values === undefined || values.length === 0) continue;
      if (key === 'start_date' || key === 'target_date') {
        if (values.length !== 2) invalidFilter(`${key} needs a [from, to] range.`);
        children.push(
          createConditionNode({
            property: VIEW_RANGE_PROPERTIES[key],
            operator: COMPARISON_OPERATOR.RANGE,
            value: values,
          }),
        );
      } else {
        children.push(
          createConditionNode({
            property: VIEW_LIST_PROPERTIES[key],
            operator: COLLECTION_OPERATOR.IN,
            value: [...new Set(values)],
          }),
        );
      }
    }
  } catch (error) {
    if (error instanceof FilterValidationError) invalidFilter(error.message);
    throw error;
  }
  return children.length === 0 ? null : createAndGroupNode(children);
}
