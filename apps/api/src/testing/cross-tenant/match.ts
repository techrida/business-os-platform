import type { CrossTenantBuilder } from './builder';

export interface SweepRoute {
  /** 'GET', 'POST', 'PUT', 'PATCH' or 'DELETE'. */
  method: string;
  /** The path as declared, for example '/v1/admin/departments/:id/retire'. */
  template: string;
}

export type CoverageRule =
  'no_builder' | 'two_builders' | 'pending_and_built' | 'stale_pending' | 'stale_builder';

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
  const problems: CoverageProblem[] = [];

  for (const family of sorted(live)) {
    if (built.has(family) || pendingSet.has(family)) continue;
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
