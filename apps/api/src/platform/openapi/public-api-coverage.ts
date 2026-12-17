import 'reflect-metadata';

import type { PublicApiRoute } from '@bos/contracts';
import { RequestMethod, type INestApplicationContext } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';

import { CAN_KEY, PUBLIC_API_KEY } from '../authz/decorators';

const asArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [''];

const join = (a: string, b: string): string =>
  '/' +
  [a, b]
    .flatMap((part) => part.split('/'))
    .filter((part) => part.length > 0)
    .join('/');

/** Compares @PublicApi() handlers and their permissions with the public contracts registry. */
export function findPublicApiGaps(
  app: INestApplicationContext,
  routes: readonly PublicApiRoute[],
): string[] {
  const discovery = new DiscoveryService(app.get(ModulesContainer, { strict: false }));
  const scanner = new MetadataScanner();
  const reflector = new Reflector();
  const marked = new Map<string, { where: string; can: string | undefined }>();
  for (const wrapper of discovery.getControllers()) {
    const controller = wrapper.metatype;
    if (typeof controller !== 'function') continue;
    const prototype = controller.prototype as Record<string, unknown>;
    const controllerPaths = asArray(Reflect.getMetadata(PATH_METADATA, controller));
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[name];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue;
      const targets = [handler, controller];
      const read = (key: string): unknown => reflector.getAllAndOverride<unknown>(key, targets);
      if (read(PUBLIC_API_KEY) !== true) continue;
      for (const base of controllerPaths) {
        for (const sub of asArray(Reflect.getMetadata(PATH_METADATA, handler))) {
          const verb = RequestMethod[method];
          const path = join(base, sub);
          marked.set(`${verb} ${path}`, {
            where: `${verb} ${path} (${controller.name}.${name})`,
            can: reflector.getAllAndOverride<string>(CAN_KEY, targets),
          });
        }
      }
    }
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
