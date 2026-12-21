import type { CrossTenantBuilder } from './builder';

export interface SweepRoute {
  /** 'GET', 'POST', 'PUT', 'PATCH' or 'DELETE'. */
  method: string;
  /** The path as declared, for example '/v1/admin/departments/:id/retire'. */
  template: string;
}

export type CoverageRule =
  | 'no_builder'
  | 'two_builders'
  | 'pending_and_built'
  | 'stale_pending'
  | 'stale_builder'
  | 'not_record_and_covered'
  | 'stale_not_record';

/**
 * Families whose parameter is not a tenant record, with the reason. A family goes here only by a lead ruling
 * (RESOLUTIONS-R3), when its parameter names a fixed code registry entry that every tenant has. Each entry names the
 * integration test that proves tenant isolation.
 */
export const CROSS_TENANT_NOT_RECORDS: Readonly<Record<string, string>> = {
  '/v1/reports':
    'R-83: :key names a registered report, the same in every tenant; tenant isolation is proven by ' +
    'reports.integration.test.ts "a caller of another tenant gets none of tenant A rows from any report"',
  '/v1/procurement/reports':
    'R-83: :name is one of the nine fixed names of ProcurementReportNameSchema, the same in every tenant; ' +
    'tenant and entity isolation is proven by ' +
    'apps/api/src/modules/procurement/reports/procurement-reports.integration.test.ts "reads only the caller ' +
    'entity, never a sibling entity or another tenant" and its export twin',
  '/v1/payroll/reports':
    'R-83: :key is one of the six fixed PAYROLL_REPORT_KEYS, the same in every tenant; tenant isolation is ' +
    'proven by apps/api/src/modules/payroll/outputs/payroll-outputs.integration.test.ts ' +
    '"P3 a foreign tenant gets no report of this run"',
  '/v1/inventory/reports':
    'R-83: :name is one of the fixed INVENTORY_REPORT_NAMES (valuation, movements, serials, batches, ' +
    'deliveries, returns, warranty, counts, reorder); the same keys apply to GET /v1/inventory/reports/:name ' +
    'and GET /v1/inventory/reports/:name/export.csv, and tenant data scoping is covered by ' +
    'apps/api/src/modules/inventory/reports/inventory-reports.integration.test.ts',
  '/v1/me/sessions':
    'R-83: task-approved route exception; :ref is a 64-hex opaque live-session reference validated by ' +
    'SessionRefSchema and held by the external session directory, not a tenant-owned database record; ' +
    'the exact route is POST /v1/me/sessions/:ref/revoke and MySessionsService only resolves sessions for ' +
    'the authenticated user',
};

export interface CoverageProblem {
  rule: CoverageRule;
  family: string;
  detail: string;
}

const isParameter = (segment: string): boolean => segment.startsWith(':');

/** True when the template has at least one ':name' segment. */
export function isAddressable(template: string): boolean {
  return template.split('/').some(isParameter);
}

/** The template cut off before its last ':name' segment. */
export function familyOf(template: string): string {
  const segments = template.split('/');
  const last = segments.findLastIndex(isParameter);
  return last === -1 ? template : segments.slice(0, last).join('/');
}

/** The template with every ':name' replaced by params[name]. */
export function fillTemplate(template: string, params: Readonly<Record<string, string>>): string {
  return template
    .split('/')
    .map((segment) => {
      if (!isParameter(segment)) return segment;
      const name = segment.slice(1);
      const value = params[name];
      if (value === undefined) {
        throw new Error('cross-tenant: no value for :' + name + ' in ' + template);
      }
      return encodeURIComponent(value);
    })
    .join('/');
}

/** `METHOD /template`, the key of `CrossTenantBuilder.bodies`. */
export function routeKey(route: SweepRoute): string {
  return route.method + ' ' + route.template;
}

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

export function checkCoverage(
  routes: readonly SweepRoute[],
  builders: readonly CrossTenantBuilder[],
  pending: readonly string[],
  notRecords: Readonly<Record<string, string>> = CROSS_TENANT_NOT_RECORDS,
): CoverageProblem[] {
  const addressable = routes.filter((r) => isAddressable(r.template));
  const live = new Set(addressable.map((r) => familyOf(r.template)));
  const built = new Map<string, number>();
  for (const builder of builders) {
    for (const family of new Set(builder.families)) {
      built.set(family, (built.get(family) ?? 0) + 1);
    }
  }
  const pendingSet = new Set(pending);
  const notRecordSet = new Set(Object.keys(notRecords));
  const problems: CoverageProblem[] = [];

  for (const family of sorted(live)) {
    if (built.has(family) || pendingSet.has(family) || notRecordSet.has(family)) continue;
    const keys = addressable.filter((r) => familyOf(r.template) === family).map(routeKey);
    problems.push({
      rule: 'no_builder',
      family,
      detail: 'add a <name>.cross-tenant.ts builder for: ' + keys.join(', '),
    });
  }
  for (const family of sorted(built.keys())) {
    const count = built.get(family) ?? 0;
    if (count > 1) {
      problems.push({ rule: 'two_builders', family, detail: `covered by ${count} builders` });
    }
  }
  for (const family of sorted(pendingSet)) {
    if (built.has(family)) {
      problems.push({
        rule: 'pending_and_built',
        family,
        detail: 'remove it from CROSS_TENANT_PENDING',
      });
    }
  }
  for (const family of sorted(pendingSet)) {
    if (!live.has(family)) {
      problems.push({
        rule: 'stale_pending',
        family,
        detail: 'no route has this family; remove it from CROSS_TENANT_PENDING',
      });
    }
  }
  for (const family of sorted(built.keys())) {
    if (!live.has(family)) {
      problems.push({ rule: 'stale_builder', family, detail: 'no route has this family' });
    }
  }
  for (const family of sorted(notRecordSet)) {
    if (built.has(family) || pendingSet.has(family)) {
      problems.push({
        rule: 'not_record_and_covered',
        family,
        detail: 'a family in CROSS_TENANT_NOT_RECORDS must have no builder and must not be pending',
      });
    }
    if (!live.has(family)) {
      problems.push({
        rule: 'stale_not_record',
        family,
        detail: 'no route has this family; remove it from CROSS_TENANT_NOT_RECORDS',
      });
    }
  }
  return problems;
}

/** The families of `routes` that no builder covers, sorted, without duplicates. */
export function uncoveredFamilies(
  routes: readonly SweepRoute[],
  builders: readonly CrossTenantBuilder[],
): string[] {
  const covered = new Set(builders.flatMap((b) => b.families));
  return sorted(
    routes
      .filter((r) => isAddressable(r.template))
      .map((r) => familyOf(r.template))
      .filter((family) => !covered.has(family)),
  );
}

const CONTROL_METHODS = ['GET', 'PATCH', 'PUT', 'POST', 'DELETE'];

/** The route that tenant A's own user must be able to call: the proof that the builder made a real record. */
export function pickControlRoute(routes: readonly SweepRoute[]): SweepRoute | undefined {
  const ordered = [...routes].sort(
    (x, y) =>
      (x.template < y.template ? -1 : x.template > y.template ? 1 : 0) ||
      (x.method < y.method ? -1 : x.method > y.method ? 1 : 0),
  );
  for (const method of CONTROL_METHODS) {
    const found = ordered.find((r) => r.method === method);
    if (found !== undefined) return found;
  }
  return undefined;
}
