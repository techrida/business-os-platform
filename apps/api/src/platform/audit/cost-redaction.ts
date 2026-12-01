// The audit trail's output filter for internal cost figures: a quotation's (D29) and, from P5, labour cost rates,
// timesheet costs (D-P5-07), project budgets and a change request's internal cost impact. The row triggers record
// every column of app.quotation_lines (unit_cost) and app.quotation_versions (internal_cost_total, margin_pct), and a
// quotation approval request's snapshot carries marginPct; those figures leave GET /v1/audit only for a staff caller
// whose live grants hold `quotation.cost.read`. The rate columns of app.employee_cost_rates need `cost_rate.read`; the
// frozen rate and computed cost of app.timesheet_entries (and of a timesheet approval snapshot) need
// `timesheet.cost.read`; the amounts of app.project_budgets and app.project_budget_lines (and a budget approval
// request's amountNpr fact), and the internal cost and margin impact of app.project_change_requests (and of a change
// request snapshot), need `project.cost.read` (the
// permission that "reveals internal labour cost, budget cost, and profit margins on projects"). For everyone else the
// row stays in the list and only the keys are ABSENT from `before` and `after` (null would mean "no cost recorded").
//
// The stored events and the hash chain are untouched: GET /v1/audit/verify still recomputes every hash in the
// database. `canonical` is the exact text the hash covers, so it cannot be shown without the figures it holds: a side
// that lost a key has its canonical text withheld (null). Re-hashing such a row outside the API needs the permission.
//
// Table and permission names are spelled out here so the platform audit module does not load quotation or P5 code.
import type { AuditEventDto, Permission } from '@bos/contracts';

import { can } from '../authz/can';
import type { Principal } from '../authz/principal';

const COST_READ: Permission = 'quotation.cost.read';
const COST_RATE_READ: Permission = 'cost_rate.read';
const TIMESHEET_COST_READ: Permission = 'timesheet.cost.read';
const PROJECT_COST_READ: Permission = 'project.cost.read';

/** Same value as the approvals engine's quotation document type (QUOTATION_VERSION_DOCUMENT_TYPE). */
const QUOTATION_DOCUMENT_TYPE = 'quotation_version';

/** Same value as the P5 timesheet approval document type (TIMESHEET_ENTRY_DOCUMENT_TYPE in access-catalogue.ts). */
const TIMESHEET_DOCUMENT_TYPE = 'timesheet_entry';

/** Same value as the P5 change request document type (CHANGE_REQUEST_DOCUMENT_TYPE in access-catalogue.ts). */
const CHANGE_REQUEST_DOCUMENT_TYPE = 'change_request';

/** Same value as the P5 budget document type (PROJECT_BUDGET_DOCUMENT_TYPE in access-catalogue.ts). */
const PROJECT_BUDGET_DOCUMENT_TYPE = 'project_budget';

/** The permission that reveals some cost keys, and the keys it reveals. */
export interface CostKeys {
  permission: Permission;
  keys: readonly string[];
}

/**
 * Row columns that hold a cost figure, by audited table (the trigger's entity type is the bare table name). The P5
 * table and column names are exactly the columns migration 0224 creates (packages/db/src/projects.test.ts checks
 * every one exists): a column it adds under another name is not redacted until it is listed here.
 */
export const COST_COLUMNS_BY_TABLE: ReadonlyMap<string, CostKeys> = new Map([
  ['quotation_lines', { permission: COST_READ, keys: ['unit_cost'] }],
  ['quotation_versions', { permission: COST_READ, keys: ['internal_cost_total', 'margin_pct'] }],
  ['employee_cost_rates', { permission: COST_RATE_READ, keys: ['hourly_rate', 'daily_rate'] }],
  [
    'timesheet_entries',
    { permission: TIMESHEET_COST_READ, keys: ['frozen_cost_rate', 'computed_cost'] },
  ],
  ['project_budgets', { permission: PROJECT_COST_READ, keys: ['total_amount', 'total_npr_equiv'] }],
  ['project_budget_lines', { permission: PROJECT_COST_READ, keys: ['amount', 'npr_equiv'] }],
  [
    'project_change_requests',
    { permission: PROJECT_COST_READ, keys: ['internal_cost_impact_npr', 'margin_impact_pct'] },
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

/**
 * Keys of an approval request's routing facts (the approval_requests.facts column) that hold a cost figure, by
 * document type. A project budget's amountNpr is the version's NPR total (ProjectBudgetApprovalFactsSchema); a change
 * request's and a UAT waiver's amountNpr are the customer price and the billing unblocked, not internal cost.
 */
export const FACTS_COST_KEYS_BY_DOCUMENT_TYPE: ReadonlyMap<string, CostKeys> = new Map([
  [PROJECT_BUDGET_DOCUMENT_TYPE, { permission: PROJECT_COST_READ, keys: ['amountNpr'] }],
]);

/** The approval_requests jsonb columns that may carry cost figures, with the keys each holds by document type. */
const APPROVAL_REQUEST_COST_FIELDS: readonly (readonly [string, ReadonlyMap<string, CostKeys>])[] =
  [
    ['snapshot', SNAPSHOT_COST_KEYS_BY_DOCUMENT_TYPE],
    ['facts', FACTS_COST_KEYS_BY_DOCUMENT_TYPE],
  ];

/** Every permission that guards some cost figure in the trail. */
const COST_PERMISSIONS: readonly Permission[] = [
  ...new Set(
    [
      ...COST_COLUMNS_BY_TABLE.values(),
      ...SNAPSHOT_COST_KEYS_BY_DOCUMENT_TYPE.values(),
      ...FACTS_COST_KEYS_BY_DOCUMENT_TYPE.values(),
    ].map((entry) => entry.permission),
  ),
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
    const documentType = side.document_type;
    let result = side;
    for (const [field, keysByType] of APPROVAL_REQUEST_COST_FIELDS) {
      const costKeys = keysByType.get(documentType);
      const value = result[field];
      if (
        costKeys !== undefined &&
        !allowed.has(costKeys.permission) &&
        isObject(value) &&
        costKeys.keys.some((key) => key in value)
      ) {
        result = { ...result, [field]: without(value, costKeys.keys) };
      }
    }
    return result;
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
