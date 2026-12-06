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

/** True when the template has at least one ':name' segment. */
export function isAddressable(_template: string): boolean {
  throw new Error('not implemented');
}

/** The template cut off before its last ':name' segment. */
export function familyOf(_template: string): string {
  throw new Error('not implemented');
}

/** The template with every ':name' replaced by params[name]. */
export function fillTemplate(_template: string, _params: Readonly<Record<string, string>>): string {
  throw new Error('not implemented');
}

/** `METHOD /template`, the key of `CrossTenantBuilder.bodies`. */
export function routeKey(_route: SweepRoute): string {
  throw new Error('not implemented');
}

export function checkCoverage(
  _routes: readonly SweepRoute[],
  _builders: readonly CrossTenantBuilder[],
  _pending: readonly string[],
): CoverageProblem[] {
  throw new Error('not implemented');
}

/** The families of `routes` that no builder covers, sorted, without duplicates. */
export function uncoveredFamilies(
  _routes: readonly SweepRoute[],
  _builders: readonly CrossTenantBuilder[],
): string[] {
  throw new Error('not implemented');
}

/** The route that tenant A's own user must be able to call: the proof that the builder made a real record. */
export function pickControlRoute(_routes: readonly SweepRoute[]): SweepRoute | undefined {
  throw new Error('not implemented');
}
