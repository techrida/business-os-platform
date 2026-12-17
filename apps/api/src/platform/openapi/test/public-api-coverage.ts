import 'reflect-metadata';

import type { PublicApiRoute } from '@bos/contracts';
import type { INestApplicationContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { CAN_KEY, PUBLIC_API_KEY } from '../../authz/decorators';
import { discoverRoutes } from '../../authz/route-policy.check';

/** Compares @PublicApi() handlers and their permissions with the public contracts registry. */
export function findPublicApiGaps(
  app: INestApplicationContext,
  routes: readonly PublicApiRoute[],
): string[] {
  const reflector = new Reflector();
  const marked = new Map<string, { where: string; can: string | undefined }>();
  for (const route of discoverRoutes(app)) {
    if (reflector.getAllAndOverride<unknown>(PUBLIC_API_KEY, route.targets) !== true) continue;
    marked.set(`${route.method} ${route.template}`, {
      where: `${route.method} ${route.template} (${route.controller}.${route.handler})`,
      can: reflector.getAllAndOverride<string>(CAN_KEY, route.targets),
    });
  }
  const gaps: string[] = [];
  for (const [key, { where, can }] of marked) {
    if (can === undefined) {
      gaps.push(`${where}: marked @PublicApi() without @Can()`);
      continue;
    }
    const row = routes.find((route) => `${route.method} ${route.path}` === key);
    if (!row) {
      gaps.push(`${where}: marked @PublicApi() but missing from PUBLIC_API_ROUTES`);
      continue;
    }
    if (row.permission !== can)
      gaps.push(`${where}: PUBLIC_API_ROUTES says ${row.permission}, @Can says ${String(can)}`);
  }
  for (const row of routes) {
    if (!marked.has(`${row.method} ${row.path}`))
      gaps.push(
        `${row.method} ${row.path}: in PUBLIC_API_ROUTES but no route marked @PublicApi() answers it`,
      );
  }
  return gaps;
}
