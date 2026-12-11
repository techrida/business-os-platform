import 'reflect-metadata';

import type { PublicApiRoute } from '@bos/contracts';
import type { INestApplicationContext } from '@nestjs/common';

/**
 * Compares the routes marked @PublicApi() with PUBLIC_API_ROUTES. Returns one line per difference; empty when
 * they agree. Same scan as findUnmarkedRoutes (route-policy.check.ts).
 */
export function findPublicApiGaps(
  app: INestApplicationContext,
  routes: readonly PublicApiRoute[],
): string[] {
  throw new Error('not implemented');
}
