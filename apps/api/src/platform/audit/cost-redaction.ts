// The audit trail's output filter for internal cost figures: a quotation's (D29) and, from P5, labour cost rates,
// timesheet costs (D-P5-07) and a change request's internal cost impact. The row triggers record every column of
// app.quotation_lines (unit_cost) and app.quotation_versions (internal_cost_total, margin_pct), and a quotation
// approval request's snapshot carries marginPct; those figures leave GET /v1/audit only for a staff caller whose live
// grants hold `quotation.cost.read`. The rate columns of app.employee_cost_rates need `cost_rate.read`; the frozen
// rate and computed cost of app.timesheet_entries (and of a timesheet approval snapshot) need `timesheet.cost.read`;
// the internal cost and margin impact of app.project_change_requests (and of a change request snapshot) need
// `project.cost.read`. For everyone else the row stays in the list and only the keys are ABSENT from `before` and
// `after` (null would mean "no cost recorded").
//
// Budget figures are not filtered here (lead decision, P5-U1 fix round 2): the amounts of app.project_budgets and
// app.project_budget_lines, and a budget approval request's amountNpr fact, follow `project.budget.read` (record
// scoped, as ProjectBudgetDto and the seeded grants have it), not `project.cost.read`.
//
// The stored events and the hash chain are untouched: GET /v1/audit/verify still recomputes every hash in the
// database. `canonical` is the exact text the hash covers, so it cannot be shown without the figures it holds: a side
// that lost a key has its canonical text withheld (null). Re-hashing such a row outside the API needs the permission.
//
// The same filter withholds app.approval_requests.eligible_snapshot (who was eligible per step, migration 0303) from a
// caller without `approvals.requests.act`, as the approval request DTO does (X-W04 review).
//
// Table and permission names are spelled out here so the platform audit module does not load quotation or P5 code.
import type { AuditEventDto, Permission } from '@bos/contracts';

import { can } from '../authz/can';
import type { Principal } from '../authz/principal';

const COST_READ: Permission = 'quotation.cost.read';
const COST_RATE_READ: Permission = 'cost_rate.read';
const TIMESHEET_COST_READ: Permission = 'timesheet.cost.read';
const PROJECT_COST_READ: Permission = 'project.cost.read';
const INVENTORY_COST_READ: Permission = 'inventory.cost.read';
const APPROVALS_ACT: Permission = 'approvals.requests.act';

/** Same value as the approvals engine's quotation document type (QUOTATION_VERSION_DOCUMENT_TYPE). */
const QUOTATION_DOCUMENT_TYPE = 'quotation_version';

/** Same value as the P5 timesheet approval document type (TIMESHEET_ENTRY_DOCUMENT_TYPE in access-catalogue.ts). */
const TIMESHEET_DOCUMENT_TYPE = 'timesheet_entry';

/** Same value as the P5 change request document type (CHANGE_REQUEST_DOCUMENT_TYPE in access-catalogue.ts). */
const CHANGE_REQUEST_DOCUMENT_TYPE = 'change_request';

/** The permission that reveals some cost keys, and the keys it reveals. */
export interface CostKeys {
  permission: Permission;
  keys: readonly string[];
}

/**
 * Row columns that hold a cost figure, by audited table (the trigger's entity type is the bare table name). The P5
 * table and column names are exactly the columns migrations 0224 and 0227 (the billable rates and amounts) create
 * (packages/db/src/projects.test.ts checks every one exists): a column they add under another name is not redacted
 * until it is listed here.
 */
export const COST_COLUMNS_BY_TABLE: ReadonlyMap<string, CostKeys> = new Map([
  ['quotation_lines', { permission: COST_READ, keys: ['unit_cost'] }],
  ['quotation_versions', { permission: COST_READ, keys: ['internal_cost_total', 'margin_pct'] }],
  [
    'employee_cost_rates',
    {
      permission: COST_RATE_READ,
      keys: ['hourly_rate', 'daily_rate', 'billable_hourly_rate', 'billable_daily_rate'],
    },
  ],
  [
    'timesheet_entries',
    {
      permission: TIMESHEET_COST_READ,
      keys: [
        'frozen_cost_rate',
        'computed_cost',
        'frozen_billable_rate',
        'computed_billable_amount',
      ],
    },
  ],
  [
    'project_change_requests',
    { permission: PROJECT_COST_READ, keys: ['internal_cost_impact_npr', 'margin_impact_pct'] },
  ],
  // P7 Supply: stock cost and value (names/supply/keys.md 3). The approval snapshot of a stock_adjustment is not
  // filtered: its approvers must see the value.
  ['catalog_items', { permission: INVENTORY_COST_READ, keys: ['standard_cost'] }],
  ['stock_movements', { permission: INVENTORY_COST_READ, keys: ['value_npr'] }],
  ['stock_item_costs', { permission: INVENTORY_COST_READ, keys: ['value_npr'] }],
  ['stock_serials', { permission: INVENTORY_COST_READ, keys: ['cost_npr'] }],
  ['receipt_lines', { permission: INVENTORY_COST_READ, keys: ['stock_value_npr'] }],
  ['delivery_order_lines', { permission: INVENTORY_COST_READ, keys: ['cost_npr'] }],
  ['stock_issue_lines', { permission: INVENTORY_COST_READ, keys: ['cost_npr'] }],
  ['stock_adjustments', { permission: INVENTORY_COST_READ, keys: ['total_value_npr'] }],
  [
    'stock_adjustment_lines',
    { permission: INVENTORY_COST_READ, keys: ['unit_value_npr', 'value_npr'] },
  ],
  ['stock_count_lines', { permission: INVENTORY_COST_READ, keys: ['variance_value_npr'] }],
  [
    'stock_return_lines',
    {
      permission: INVENTORY_COST_READ,
      keys: ['value_npr', 'billed_value_npr', 'unbilled_value_npr'],
    },
  ],
]);

/** Keys of an approval snapshot that hold a cost figure, by document type (the keys the approvals API strips). */
export const SNAPSHOT_COST_KEYS_BY_DOCUMENT_TYPE: ReadonlyMap<string, CostKeys> = new Map([
  [QUOTATION_DOCUMENT_TYPE, { permission: COST_READ, keys: ['marginPct', 'internalCostTotal'] }],
  [
    TIMESHEET_DOCUMENT_TYPE,
    { permission: TIMESHEET_COST_READ, keys: ['frozenCostRate', 'computedCost'] },
  ],
  [
    CHANGE_REQUEST_DOCUMENT_TYPE,
    { permission: PROJECT_COST_READ, keys: ['internalCostImpactNpr', 'marginImpactPct'] },
  ],
]);

/** Keys of a quotation approval request's routing facts that reveal the margin (C09), behind `quotation.cost.read`. */
const QUOTATION_FACT_COST_KEYS: readonly string[] = ['marginPct', 'marginKnown'];

/**
 * The column of app.approval_requests that names who was eligible per step at submit (migration 0303). Not a cost
 * figure, but it leaves the trail on the same terms: only for a caller who may act on approval requests.
 */
const ELIGIBLE_SNAPSHOT_KEYS: readonly string[] = ['eligible_snapshot'];

/** Every permission that guards some figure in the trail. */
const COST_PERMISSIONS: readonly Permission[] = [
  ...new Set([
    ...[...COST_COLUMNS_BY_TABLE.values(), ...SNAPSHOT_COST_KEYS_BY_DOCUMENT_TYPE.values()].map(
      (entry) => entry.permission,
    ),
    APPROVALS_ACT,
  ]),
];

/** May `p` see the figures `permission` guards? Same rule as the record reads: an active staff user with the grant. */
function mayRead(p: Principal | undefined, permission: Permission): boolean {
  return p !== undefined && p.orgKind === 'staff' && can(p, permission).allowed;
}

/** May `p` see quotation cost figures in the trail? */
export function mayReadCostFigures(p: Principal | undefined): boolean {
  return mayRead(p, COST_READ);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function without(
  object: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
}

/**
 * One side (`before` or `after`) of `entityType`'s row without the cost figures whose permission is not in
 * `allowed`, or the same value if it has none.
 */
function sideWithoutCost(
  entityType: string,
  side: unknown,
  allowed: ReadonlySet<Permission>,
): unknown {
  if (!isObject(side)) return side;
  const table = COST_COLUMNS_BY_TABLE.get(entityType);
  if (table !== undefined) {
    if (allowed.has(table.permission)) return side;
    return table.keys.some((key) => key in side) ? without(side, table.keys) : side;
  }
  if (entityType === 'approval_requests' && typeof side.document_type === 'string') {
    let out = side;
    const snapshotKeys = SNAPSHOT_COST_KEYS_BY_DOCUMENT_TYPE.get(side.document_type);
    const snapshot = side.snapshot;
    if (
      snapshotKeys !== undefined &&
      !allowed.has(snapshotKeys.permission) &&
      isObject(snapshot) &&
      snapshotKeys.keys.some((key) => key in snapshot)
    ) {
      out = { ...out, snapshot: without(snapshot, snapshotKeys.keys) };
    }
    // C09 (R-81): a quotation request's routing facts carry the margin too.
    const facts = side.facts;
    if (
      side.document_type === QUOTATION_DOCUMENT_TYPE &&
      !allowed.has(COST_READ) &&
      isObject(facts) &&
      QUOTATION_FACT_COST_KEYS.some((key) => key in facts)
    ) {
      out = { ...out, facts: without(facts, QUOTATION_FACT_COST_KEYS) };
    }
    if (!allowed.has(APPROVALS_ACT) && ELIGIBLE_SNAPSHOT_KEYS.some((key) => key in out)) {
      out = without(out, ELIGIBLE_SNAPSHOT_KEYS);
    }
    return out;
  }
  return side;
}

/**
 * `event` without the cost figures whose permission is not in `allowed` (by default none is, so every figure goes).
 * Pure: a copy, or the same event when it holds none.
 */
export function withoutCostFigures(
  event: AuditEventDto,
  allowed: ReadonlySet<Permission> = new Set(),
): AuditEventDto {
  const before = sideWithoutCost(event.entityType, event.before, allowed);
  const after = sideWithoutCost(event.entityType, event.after, allowed);
  if (before === event.before && after === event.after) return event;
  return {
    ...event,
    before,
    after,
    canonical: {
      ...event.canonical,
      before: before === event.before ? event.canonical.before : null,
      after: after === event.after ? event.canonical.after : null,
    },
  };
}

/**
 * A page of events as `p` may see it: each cost figure stays only when `p` holds the permission that guards it
 * (`quotation.cost.read`, `cost_rate.read`, `timesheet.cost.read` or `project.cost.read`); the others are removed.
 */
export function eventsVisibleTo<E extends AuditEventDto>(
  p: Principal | undefined,
  events: E[],
): E[] {
  const allowed = new Set(COST_PERMISSIONS.filter((permission) => mayRead(p, permission)));
  if (allowed.size === COST_PERMISSIONS.length) return events;
  return events.map((e) => withoutCostFigures(e, allowed) as E);
}
