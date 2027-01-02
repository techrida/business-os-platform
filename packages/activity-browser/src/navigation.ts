import {
  isExcludedActivityPath,
  matchActivityRoute,
  type ActivitySurface,
} from '@bos/contracts/constants';

export { isExcludedActivityPath };

export interface RouteResolution {
  /** Excluded surfaces are never captured. */
  excluded: boolean;
  /** Finite RouteCode, or 'unmapped' for an unknown path; null when excluded. */
  route: string | null;
}

/**
 * Resolves a raw pathname before any capture: excluded paths return `{ excluded: true, route: null }`,
 * unknown paths collapse to `unmapped` (never a raw path/query), known paths map to their RouteCode.
 */
export function resolveActivityRoute(surface: ActivitySurface, rawPathname: string): RouteResolution {
  if (!rawPathname || typeof rawPathname !== 'string') return { excluded: false, route: 'unmapped' };
  if (isExcludedActivityPath(surface, rawPathname)) return { excluded: true, route: null };
  return { excluded: false, route: matchActivityRoute(surface, rawPathname) ?? 'unmapped' };
}

export function routeCodeForPathname(surface: ActivitySurface, pathname: string): string {
  return resolveActivityRoute(surface, pathname).route ?? 'excluded';
}

/** Routes are compared by code only; raw query strings are never sent. */
export function sameView(previousCode: string, previousSearch: string, nextCode: string, nextSearch: string): boolean {
  return previousCode === nextCode && previousSearch === nextSearch;
}
