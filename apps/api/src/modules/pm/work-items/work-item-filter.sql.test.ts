// The filter translation is pure, so its SQL text and bound parameters are pinned here without a database; the
// integration tests prove the same fragments select the right rows.
import { UnprocessableEntityException } from '@nestjs/common';
import type { TFilterExpression } from '@bos/pm-core';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { PM_RULE_DETAIL } from '../pm-errors';
import {
  type PmViewFilters,
  viewFiltersToExpression,
  workItemExpressionToSql,
  workItemFilterToSql,
} from './work-item-filter.sql';

const dialect = new PgDialect();

const U1 = '0a000000-0000-4000-8000-000000000001';
const U2 = '0a000000-0000-4000-8000-0000000000a2';

const WI = '"app"."pm_work_items"';

function render(fragment: SQL | undefined): { sql: string; params: unknown[] } {
  if (fragment === undefined) throw new Error('expected a predicate');
  // Only text and values: the driver typings drizzle also returns are not part of the contract.
  const { sql, params } = dialect.sqlToQuery(fragment);
  return { sql, params };
}

function filter(external: unknown): { sql: string; params: unknown[] } {
  return render(workItemFilterToSql(JSON.stringify(external)));
}

/** The `details.rule` of the 422 that `run` throws. */
function ruleOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    const body = (error as UnprocessableEntityException).getResponse() as {
      code?: unknown;
      details?: Record<string, unknown>;
    };
    expect(body.code).toBe('unprocessable');
    expect(body.details?.filters).toEqual(expect.any(String));
    return body.details?.[PM_RULE_DETAIL];
  }
  throw new Error('expected a 422');
}

describe('workItemFilterToSql: no filter', () => {
  it.each([undefined, '', '   ', '{}', 'null'])('gives undefined for %j', (encoded) => {
    expect(workItemFilterToSql(encoded)).toBeUndefined();
  });
});

describe('workItemFilterToSql: SQL per property and operator', () => {
  it('state_id exact and in', () => {
    expect(filter({ state_id__exact: U1 })).toEqual({
      sql: `${WI}."state_id" = $1::uuid`,
      params: [U1],
    });
    expect(filter({ state_id__in: `${U1},${U2}` })).toEqual({
      sql: `${WI}."state_id" = ANY($1::uuid[])`,
      params: [[U1, U2]],
    });
  });

  it('module_id maps to milestone_id and created_by_id to created_by', () => {
    expect(filter({ module_id__in: U1 })).toEqual({
      sql: `${WI}."milestone_id" = ANY($1::uuid[])`,
      params: [[U1]],
    });
    expect(filter({ created_by_id__exact: U2 })).toEqual({
      sql: `${WI}."created_by" = $1::uuid`,
      params: [U2],
    });
  });

  it('priority exact and in', () => {
    expect(filter({ priority__exact: 'high' })).toEqual({
      sql: `${WI}."priority" = $1::text`,
      params: ['high'],
    });
    expect(filter({ priority__in: 'urgent,high' })).toEqual({
      sql: `${WI}."priority" = ANY($1::text[])`,
      params: [['urgent', 'high']],
    });
  });

  it('state_group reads the group of the item state in the same tenant', () => {
    expect(filter({ state_group__in: 'started,completed' })).toEqual({
      sql: `EXISTS (SELECT 1 FROM "app"."pm_states" WHERE "app"."pm_states"."tenant_id" = ${WI}."tenant_id" AND "app"."pm_states"."id" = ${WI}."state_id" AND "app"."pm_states"."group" = ANY($1::text[]))`,
      params: [['started', 'completed']],
    });
  });

  it('assignee_id, label_id and cycle_id are EXISTS on their join tables', () => {
    expect(filter({ assignee_id__in: `${U1},${U2}` })).toEqual({
      sql: `EXISTS (SELECT 1 FROM "app"."pm_work_item_assignees" WHERE "app"."pm_work_item_assignees"."tenant_id" = ${WI}."tenant_id" AND "app"."pm_work_item_assignees"."work_item_id" = ${WI}."id" AND "app"."pm_work_item_assignees"."user_id" = ANY($1::uuid[]))`,
      params: [[U1, U2]],
    });
    expect(filter({ label_id__exact: U1 })).toEqual({
      sql: `EXISTS (SELECT 1 FROM "app"."pm_work_item_labels" WHERE "app"."pm_work_item_labels"."tenant_id" = ${WI}."tenant_id" AND "app"."pm_work_item_labels"."work_item_id" = ${WI}."id" AND "app"."pm_work_item_labels"."label_id" = $1::uuid)`,
      params: [U1],
    });
    expect(filter({ cycle_id__in: U2 })).toEqual({
      sql: `EXISTS (SELECT 1 FROM "app"."pm_cycle_work_items" WHERE "app"."pm_cycle_work_items"."tenant_id" = ${WI}."tenant_id" AND "app"."pm_cycle_work_items"."work_item_id" = ${WI}."id" AND "app"."pm_cycle_work_items"."cycle_id" = ANY($1::uuid[]))`,
      params: [[U2]],
    });
  });

  it('start_date and target_date: exact and inclusive range', () => {
    expect(filter({ start_date__exact: '2024-03-05' })).toEqual({
      sql: `${WI}."start_date" = $1::date`,
      params: ['2024-03-05'],
    });
    expect(filter({ target_date__range: '2024-01-01,2024-01-31' })).toEqual({
      sql: `(${WI}."target_date" >= $1::date AND ${WI}."target_date" <= $2::date)`,
      params: ['2024-01-01', '2024-01-31'],
    });
  });

  it('created_at and updated_at match whole UTC days', () => {
    expect(filter({ created_at__exact: '2024-03-05' })).toEqual({
      sql: `(${WI}."created_at" >= ($1::timestamp AT TIME ZONE 'UTC') AND ${WI}."created_at" < (($2::timestamp + INTERVAL '1 day') AT TIME ZONE 'UTC'))`,
      params: ['2024-03-05', '2024-03-05'],
    });
    expect(filter({ updated_at__range: '2024-03-01,2024-03-31' })).toEqual({
      sql: `(${WI}."updated_at" >= ($1::timestamp AT TIME ZONE 'UTC') AND ${WI}."updated_at" < (($2::timestamp + INTERVAL '1 day') AT TIME ZONE 'UTC'))`,
      params: ['2024-03-01', '2024-03-31'],
    });
  });

  it('an AND group joins its children and numbers parameters through nested groups', () => {
    expect(
      filter({
        and: [
          { priority__exact: 'high' },
          { and: [{ state_id__in: U1 }, { target_date__range: '2024-01-01,2024-01-31' }] },
        ],
      }),
    ).toEqual({
      sql: `(${WI}."priority" = $1::text AND (${WI}."state_id" = ANY($2::uuid[]) AND (${WI}."target_date" >= $3::date AND ${WI}."target_date" <= $4::date)))`,
      params: ['high', [U1], '2024-01-01', '2024-01-31'],
    });
  });
});

describe('workItemFilterToSql: 422', () => {
  it.each([
    ['text that is not JSON', 'not json'],
    ['a property outside the schema', JSON.stringify({ foo__in: 'a' })],
    ['an operator the property does not allow', JSON.stringify({ state_id__range: `${U1},${U2}` })],
    ['an empty AND group', JSON.stringify({ and: [] })],
    ['an id that is not a uuid', JSON.stringify({ state_id__exact: "x' OR 1=1 --" })],
    ['one bad id in a list', JSON.stringify({ assignee_id__in: `${U1},nope` })],
    ['a priority outside the allowlist', JSON.stringify({ priority__exact: 'critical' })],
    ['a duplicate list value', JSON.stringify({ priority__in: 'high,high' })],
    ['an inverted range', JSON.stringify({ target_date__range: '2024-02-01,2024-01-01' })],
    ['an impossible date', JSON.stringify({ target_date__exact: '2024-02-30' })],
    [
      'year 0000, which a Postgres date rejects',
      JSON.stringify({ start_date__exact: '0000-01-01' }),
    ],
    ['a timestamp instead of a day', JSON.stringify({ created_at__exact: '2024-01-01T10:00:00Z' })],
    [
      'a timestamp bound on a date column',
      JSON.stringify({ target_date__range: '2024-01-01,2024-01-31T00:00:00' }),
    ],
  ])('invalid_filter for %s', (_label, encoded) => {
    expect(ruleOf(() => workItemFilterToSql(encoded))).toBe('invalid_filter');
  });

  it.each([
    { mention_id__in: U1 },
    { subscriber_id__exact: U1 },
    { project_id__in: `${U1},${U2}` },
    { and: [{ priority__exact: 'high' }, { mention_id__exact: U2 }] },
  ])('unsupported_filter for %j', (external) => {
    expect(ruleOf(() => workItemFilterToSql(JSON.stringify(external)))).toBe('unsupported_filter');
  });
});

describe('workItemExpressionToSql', () => {
  it('gives undefined for no expression', () => {
    expect(workItemExpressionToSql(null)).toBeUndefined();
  });

  it('validates an expression that did not come through the codec', () => {
    const emptyList = {
      id: 'n1',
      type: 'condition',
      property: 'priority',
      operator: 'in',
      value: [],
    } as TFilterExpression<string>;
    expect(ruleOf(() => workItemExpressionToSql(emptyList))).toBe('invalid_filter');
  });
});

describe('viewFiltersToExpression', () => {
  it('gives null when nothing is set, so an unfiltered view adds no predicate', () => {
    expect(viewFiltersToExpression({})).toBeNull();
    expect(viewFiltersToExpression({ labels: [], start_date: [] })).toBeNull();
    expect(workItemExpressionToSql(viewFiltersToExpression({}))).toBeUndefined();
  });

  it('maps every view key to its filter property and operator', () => {
    const expression = viewFiltersToExpression({
      target_date: ['2024-01-01', '2024-01-31'],
      milestone: [U1],
      cycle: [U1],
      labels: [U1],
      assignees: [U1],
      priority: ['high'],
      state_group: ['started'],
      state: [U1],
      start_date: ['2024-01-01', '2024-01-01'],
    });
    expect(expression?.type).toBe('group');
    const children = expression?.type === 'group' ? expression.children : [];
    expect(
      children.map((child) =>
        child.type === 'condition' ? [child.property, child.operator, child.value] : child.type,
      ),
    ).toEqual([
      ['state_id', 'in', [U1]],
      ['state_group', 'in', ['started']],
      ['priority', 'in', ['high']],
      ['assignee_id', 'in', [U1]],
      ['label_id', 'in', [U1]],
      ['cycle_id', 'in', [U1]],
      ['module_id', 'in', [U1]],
      ['start_date', 'range', ['2024-01-01', '2024-01-01']],
      ['target_date', 'range', ['2024-01-01', '2024-01-31']],
    ]);
  });

  it('renders as one AND group with duplicate list values dropped', () => {
    expect(
      render(
        workItemExpressionToSql(
          viewFiltersToExpression({
            state: [U1, U1],
            priority: ['high'],
            target_date: ['2024-01-01', '2024-01-31'],
          }),
        ),
      ),
    ).toEqual({
      sql: `(${WI}."state_id" = ANY($1::uuid[]) AND ${WI}."priority" = ANY($2::text[]) AND (${WI}."target_date" >= $3::date AND ${WI}."target_date" <= $4::date))`,
      params: [[U1], ['high'], '2024-01-01', '2024-01-31'],
    });
  });

  it('invalid_filter for a date range that is not exactly [from, to]', () => {
    expect(ruleOf(() => viewFiltersToExpression({ target_date: ['2024-01-01'] }))).toBe(
      'invalid_filter',
    );
  });

  it('invalid_filter for a stored map the contracts schema refuses', () => {
    const stored = { state: U1 } as unknown as PmViewFilters;
    expect(ruleOf(() => viewFiltersToExpression(stored))).toBe('invalid_filter');
  });

  it('invalid_filter when a stored value is malformed', () => {
    // pm-core's node factory already refuses an inverted range, so this one fails at conversion.
    const inverted = () =>
      workItemExpressionToSql(
        viewFiltersToExpression({ start_date: ['2024-02-01', '2024-01-01'] }),
      );
    expect(ruleOf(inverted)).toBe('invalid_filter');
    const badId = viewFiltersToExpression({ labels: ['not-a-uuid'] });
    expect(ruleOf(() => workItemExpressionToSql(badId))).toBe('invalid_filter');
    const badGroup = viewFiltersToExpression({ state_group: ['done'] });
    expect(ruleOf(() => workItemExpressionToSql(badGroup))).toBe('invalid_filter');
  });
});
